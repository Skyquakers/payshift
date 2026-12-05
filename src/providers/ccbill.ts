import { createHash } from 'crypto'
import type {
  ChargeCreateParams,
  IPaymentProvidable,
  PayshiftProviderName,
} from '../common'
import { CurrencyCode } from '../currency'
import { convertCurrencyCodeToNumber } from '../utils'

export class CCBillProvider implements IPaymentProvidable {
  public name: PayshiftProviderName = 'ccbill'
  private subAccountId: string
  public salt: string
  private flexId: string
  // CCBill does not sign webhooks. Put this secret in the webhook URL that you
  // set in CCBill Admin: <hostname>/webhooks/ccbill?token=<webhookSecret>.
  public webhookSecret?: string

  constructor(
    subAccountId: string,
    salt: string,
    flexId: string,
    webhookSecret?: string
  ) {
    this.subAccountId = subAccountId
    this.salt = salt
    this.flexId = flexId
    this.webhookSecret = webhookSecret
  }

  private getAPIHost(): string {
    if (process.env.NODE_ENV === 'production') {
      return 'https://api.ccbill.com'
    } else {
      return 'https://sandbox-api.ccbill.com/'
    }
  }

  public generateFlexformDigest(
    initialPrice: string,
    initialPeriod: string,
    currencyCode: number,
    recurringPrice?: string,
    recurringPeriod?: string
  ): string {
    if (!recurringPrice || !recurringPeriod) {
      const passpharse = `${initialPrice}${initialPeriod}${currencyCode}${this.salt}`
      return createHash('md5').update(passpharse).digest('hex')
    }

    const passpharse = `${initialPrice}${initialPeriod}${recurringPrice}${recurringPeriod}${'99'}${currencyCode}${
      this.salt
    }`
    return createHash('md5').update(passpharse).digest('hex')
  }

  public generateDynamicPricingValidationDigest(
    approved: boolean,
    subscriptionOrDenialId: string
  ): string {
    const middle = approved ? 1 : 0
    const passpharse = `${subscriptionOrDenialId}${middle}${this.salt}`
    return createHash('md5').update(passpharse).digest('hex')
  }

  public createDesktopPaymentLink(charge: ChargeCreateParams): string {
    const url = new URL(this.getAPIHost())
    url.pathname = `/wap-frontflex/flexforms/${this.flexId}`
    url.searchParams.append('clientSubacc', this.subAccountId)
    const value =
      charge.currency === CurrencyCode.JPY
        ? `${String(charge.amount)}.00`
        : (charge.amount / 100).toFixed(2)
    url.searchParams.append('initialPrice', value)
    url.searchParams.append('initialPeriod', '30')

    const currencyNumber = convertCurrencyCodeToNumber(charge.currency)
    if (currencyNumber === null) {
      throw new Error('Unsupported currency')
    }

    url.searchParams.append('currencyCode', String(currencyNumber))
    const digest = this.generateFlexformDigest(
      url.searchParams.get('initialPrice') as string,
      url.searchParams.get('initialPeriod') as string,
      currencyNumber
    )
    url.searchParams.append('formDigest', digest)
    url.searchParams.append('outTradeNo', charge.outTradeNo)
    url.searchParams.append('title', charge.title)

    return url.toString()
  }

  public createSubscriptionLink(
    charge: ChargeCreateParams,
    initialPeriodInDays: number,
    recurringPeriodInDays: number
  ): string {
    const url = new URL(this.getAPIHost())
    url.pathname = `/wap-frontflex/flexforms/${this.flexId}`
    url.searchParams.append('clientSubacc', this.subAccountId)
    const value =
      charge.currency === CurrencyCode.JPY
        ? `${String(charge.amount)}.00`
        : (charge.amount / 100).toFixed(2)
    url.searchParams.append('initialPrice', value)
    url.searchParams.append('recurringPrice', value)
    url.searchParams.append('initialPeriod', String(initialPeriodInDays))
    url.searchParams.append('recurringPeriod', String(recurringPeriodInDays))
    url.searchParams.append('numRebills', '99')

    const currencyNumber = convertCurrencyCodeToNumber(charge.currency)
    if (currencyNumber === null) {
      throw new Error('Unsupported currency')
    }

    url.searchParams.append('currencyCode', String(currencyNumber))
    const digest = this.generateFlexformDigest(
      url.searchParams.get('initialPrice') as string,
      url.searchParams.get('initialPeriod') as string,
      currencyNumber,
      url.searchParams.get('recurringPrice') as string,
      url.searchParams.get('recurringPeriod') as string
    )
    url.searchParams.append('formDigest', digest)
    url.searchParams.append('outTradeNo', charge.outTradeNo)
    url.searchParams.append('title', charge.title)

    return url.toString()
  }
}
