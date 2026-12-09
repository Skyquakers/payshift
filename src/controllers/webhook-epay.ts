import type { NextFunction, Request, Response } from 'express'
import { PayshiftEventName } from '../common'
import { CurrencyCode } from '../currency'
import { trigger } from '../event-handler'
import { EventModel } from '../models/event'
import { verifyNotifySign } from '../providers/epay'

// Some EPay gateways serialize exact cent amounts with trailing zeros (e.g. 10.0000).
const MONEY_PATTERN = /^\d+(\.\d{1,2}0*)?$/

// EPay sends the notification as a GET request with signed query parameters.
export const onEPayEvent = async function (
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const epays = res.locals.epays ?? []
    if (epays.length === 0) {
      console.error('[payshift]: epay notification without an epay provider')
      return res.status(500).send('fail')
    }

    const params: Record<string, string> = {}
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof value !== 'string') {
        return res.status(400).send('fail')
      }
      params[key] = value
    }

    const signType = params.sign_type
    if (signType !== undefined && signType.toUpperCase() !== 'MD5') {
      return res.status(401).json('sign check error')
    }

    const verified = epays.some(
      (epay) =>
        String(epay.pid) === params.pid && verifyNotifySign(params, epay.key)
    )
    if (!verified) {
      console.error('[payshift]: epay notification failed sign check', {
        pid: params.pid,
        outTradeNo: params.out_trade_no,
      })
      return res.status(401).json('sign check error')
    }

    const { out_trade_no, money, trade_no, name: title, trade_status } = params

    if (!money || !MONEY_PATTERN.test(money)) {
      return res.status(400).send('fail')
    }

    let name: PayshiftEventName = 'charge.failed'
    const amount = Math.round(Number(money) * 100)

    if (trade_status === 'TRADE_SUCCESS') {
      name = 'charge.succeeded'
    }

    await trigger(name, {
      amount,
      tradeNo: trade_no,
      outTradeNo: out_trade_no,
      title,
      currency: CurrencyCode.CNY,
      provider: 'epay',
      name,
    })

    if (res.locals.dbUsed) {
      const event = new EventModel({
        settled: true,
        outTradeNo: out_trade_no,
        title,
        name,
        tradeNo: trade_no,
        amount,
      })

      await event.save()
    }

    res.status(200).send('success')
  } catch (err) {
    console.log('[payshift]: error occured in epay event:')
    console.error(err)
    res.status(500).send('fail')
  }
}
