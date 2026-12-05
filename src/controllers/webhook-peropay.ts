import { NextFunction, Request, Response } from 'express'
import { PayshiftEventName } from '../common'
import { CurrencyCode } from '../currency'
import { trigger } from '../event-handler'
import { EventModel } from '../models/event'

const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export const onPeropayEvent = async function (
  req: Request,
  res: Response,
  next: NextFunction
) {
  try {
    const peropay = res.locals.peropay
    if (!peropay) {
      console.error('[payshift]: peropay notification without a provider')
      return res.status(500).send('fail')
    }

    // Peropay does not sign notifications. Use the body only for the order
    // id and read the order from the configured Peropay endpoint.
    const id = req.body?.id
    if (typeof id !== 'string' || !ORDER_ID_PATTERN.test(id)) {
      return res.status(400).send('invalid order id')
    }

    const order = await peropay.getOrder(id)
    const eventName: PayshiftEventName = 'charge.succeeded'
    if (order.id === id && order.status === 'paid') {
      await trigger(
        eventName,
        {
          amount: order.usdcents,
          tradeNo: order.id,
          outTradeNo: order.outTradeNo,
          currency: CurrencyCode.USD,
          provider: 'peropay',
          name: eventName,
        },
        order
      )

      if (res.locals.dbUsed) {
        const event = new EventModel({
          outTradeNo: order.outTradeNo,
          tradeNo: order.id,
          name: eventName,
          currency: CurrencyCode.USD,
          provider: 'peropay',
          title: 'Peropay Payment',
        })

        await event.save()
      }

      return res.status(200).send('success')
    }

    return res.status(400).send('order is not paid')
  } catch (err) {
    console.log('[payshift]: error occured in peropay event:')
    console.error(err)
    res.status(500).send('fail')
  }
}
