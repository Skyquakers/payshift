import { NextFunction, Request, Response } from 'express'
import { CurrencyCode } from '../currency'
import { trigger } from '../event-handler'
import { converNumberToCurrencyCode, secretsEqual } from '../utils'

enum CCBillEventType {
  NewSaleSuccess = 'NewSaleSuccess',
  RenewalSuccess = 'RenewalSuccess',
}

export const onCCBillEvent = async function (
  req: Request,
  res: Response,
  next: NextFunction
) {
  console.log('[payshift]: onCCBillEvent')
  try {
    const ccbill = res.locals.ccbill
    if (!ccbill) {
      throw new Error('ccbill provider not configured')
    }
    // Without a secret the caller cannot be checked: reject every event.
    if (!ccbill.webhookSecret) {
      throw new Error('ccbill webhookSecret not configured')
    }
    const token = req.query.token
    if (
      typeof token !== 'string' ||
      !secretsEqual(token, ccbill.webhookSecret)
    ) {
      return res.status(401).send('Unauthorized')
    }

    if (!req.query.eventType) {
      throw new Error('eventType is required')
    }
    if (Buffer.isBuffer(req.body)) {
      req.body = JSON.parse(req.body.toString())
    }

    console.log(req.body)

    const eventType = req.query.eventType as CCBillEventType
    const { transactionId, billedCurrencyCode, subscriptionId } = req.body
    const currency = converNumberToCurrencyCode(Number(billedCurrencyCode))

    if (eventType === CCBillEventType.NewSaleSuccess) {
      const {
        transactionId,
        dynamicPricingValidationDigest,
        billedInitialPrice,
      } = req.body
      // While our backend department is working on this
      // you will always receive the formDigest value instead
      // so please update the calculation of this value on your side
      // to avoid issues with receiving webhooks
      // -- ccbill
      // const hash = ccbill.generateDynamicPricingValidationDigest(
      //   true,
      //   subscriptionId
      // )

      // if (hash !== dynamicPricingValidationDigest) {
      //   throw new Error(`dynamicPricingValidationDigest mismatched, expect ${hash}, got ${dynamicPricingValidationDigest}`)
      // }

      await trigger(
        'charge.succeeded',
        {
          amount:
            currency === CurrencyCode.JPY
              ? Math.round(Number(billedInitialPrice))
              : Math.round(Number(billedInitialPrice) * 100),
          tradeNo: transactionId,
          outTradeNo: req.body['X-outTradeNo'],
          currency,
          provider: 'ccbill',
          name: 'charge.succeeded',
        },
        req.body
      )
    } else if (eventType === CCBillEventType.RenewalSuccess) {
      const { billedAmount } = req.body

      await trigger(
        'invoice.paid',
        {
          provider: 'ccbill',
          name: 'invoice.paid',
          tradeNo: transactionId,
          amount:
            currency === CurrencyCode.JPY
              ? Math.round(Number(billedAmount))
              : Math.round(Number(billedAmount) * 100),
          currency,
        },
        req.body
      )
    }
    return res.status(200).send('OK')
  } catch (err: any) {
    console.log('[payshift]: error occured in ccbill event:')
    console.error(err)
    return res.status(500).send(err.message)
  }
}
