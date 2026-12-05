import axios, { AxiosResponse } from 'axios'
import { createHash, timingSafeEqual } from 'crypto'
import type {
  ChargeCreateParams,
  IPaymentProvidable,
  PayshiftProviderName,
} from '../common'

export interface EPayPaymentResult {
  code: number
  msg: string
  trade_no: string
  payurl?: string
  qrcode?: string
  urlscheme?: string
}

export type EPayType =
  | 'alipay'
  | 'wxpay'
  | 'qqpay'
  | 'bank'
  | 'jdpay'
  | 'paypal'

type EPayDevice = 'pc' | 'mobile' | 'qq' | 'wechat' | 'alipay'

export interface EPayPaymentParams {
  pid: number
  type: EPayType
  out_trade_no: string
  notify_url: string
  return_url?: string
  name: string
  money: string
  clientip?: string
  device?: EPayDevice
  param?: string
  sign: string
  sign_type: 'MD5'
}

export type PresignedEPayPaymentParams = Omit<EPayPaymentParams, 'sign'>

export interface EPayMetaParams {
  notify_url: string
  clientip: string
  return_url: string
}

const getLastPathSegment = function (pathname: string): string | undefined {
  return pathname.split('/').filter(Boolean).pop()
}

const isPhpScriptPath = function (pathname: string): boolean {
  const lastSegment = getLastPathSegment(pathname)

  return Boolean(lastSegment?.endsWith('.php'))
}

const appendScriptPath = function (pathname: string, scriptName: string): string {
  if (pathname === '/' || pathname === '') {
    return `/${scriptName}`
  }

  if (pathname.endsWith('/')) {
    return `${pathname}${scriptName}`
  }

  return `${pathname}/${scriptName}`
}

export const resolveEPayApiUrl = function (endpoint: string): URL {
  const url = new URL(endpoint)

  if (!isPhpScriptPath(url.pathname)) {
    url.pathname = appendScriptPath(url.pathname, 'mapi.php')
  }

  return url
}

export const resolveEPaySubmitUrl = function (endpoint: string): URL {
  const url = new URL(endpoint)

  if (!isPhpScriptPath(url.pathname)) {
    url.pathname = appendScriptPath(url.pathname, 'submit.php')
    return url
  }

  const segments = url.pathname.split('/')
  segments[segments.length - 1] = 'submit.php'
  url.pathname = segments.join('/')

  return url
}

export const sign = function (
  data: PresignedEPayPaymentParams,
  epayKey: string
): string {
  const keys: (keyof PresignedEPayPaymentParams)[] = []
  let phrase: string = ''

  for (const key of Object.keys(data) as (keyof PresignedEPayPaymentParams)[]) {
    if (key !== 'sign_type' && data[key]) {
      keys.push(key)
    }
  }

  for (const [index, key] of keys.sort().entries()) {
    phrase += `${key}=${data[key]}`
    if (index !== keys.length - 1) {
      phrase += '&'
    }
  }

  phrase += epayKey

  return createHash('md5').update(phrase).digest('hex')
}

const EPAY_SIGN_PATTERN = /^[a-f0-9]{32}$/i

// EPay signs a notification with MD5 over every non-empty parameter except
// sign and sign_type, sorted by name and joined as k=v&k=v, followed by the
// merchant key.
export const signNotify = function (
  params: Record<string, string>,
  epayKey: string
): string {
  const phrase = Object.keys(params)
    .filter(
      (key) => key !== 'sign' && key !== 'sign_type' && params[key] !== ''
    )
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&')

  return createHash('md5').update(`${phrase}${epayKey}`).digest('hex')
}

// Returns false when the check cannot run: a missing key would make the
// signature computable by anyone.
export const verifyNotifySign = function (
  params: Record<string, string>,
  epayKey: string
): boolean {
  const received = params.sign
  if (!epayKey || !received || !EPAY_SIGN_PATTERN.test(received)) {
    return false
  }

  const expected = Buffer.from(signNotify(params, epayKey), 'hex')
  return timingSafeEqual(expected, Buffer.from(received.toLowerCase(), 'hex'))
}

export class EPayProvider implements IPaymentProvidable {
  public name: PayshiftProviderName = 'epay'
  public pid: number
  public key: string
  public endpoint: string
  private notifyUrl?: string

  constructor(endpoint: string, pid: number, key: string, notifyUrl?: string) {
    this.pid = pid
    this.notifyUrl = notifyUrl
    this.key = key
    this.endpoint = endpoint
  }

  public async createPayment(
    charge: ChargeCreateParams,
    notifyUrl?: string
  ): Promise<Pick<EPayPaymentResult, 'payurl' | 'qrcode' | 'urlscheme'>> {
    let type: EPayType | undefined = undefined

    if (
      charge.channel === 'epay_alipay' ||
      charge.channel === 'epay_cluster_alipay'
    ) {
      type = 'alipay'
    } else {
      type = 'wxpay'
    }

    const notify_url = notifyUrl ?? this.notifyUrl

    if (!notify_url) {
      throw new Error('missing notify url')
    }

    const data: PresignedEPayPaymentParams = {
      pid: this.pid,
      out_trade_no: charge.outTradeNo,
      notify_url,
      return_url: charge.returnUrl,
      name: charge.title,
      money: (charge.amount / 100).toFixed(2),
      clientip: charge.clientIp,
      device: 'pc',
      sign_type: 'MD5',
      type,
      param: JSON.stringify({
        notify_url,
        clientip: charge.clientIp,
        return_url: charge.returnUrl,
      }),
    }

    const finalData: EPayPaymentParams = {
      ...data,
      sign: sign(data, this.key),
    }

    const url = resolveEPayApiUrl(this.endpoint)

    const unullableData: Record<string, string> = Object.entries(
      finalData
    ).reduce((acc, [key, value]) => {
      if (value !== undefined) {
        acc[key] = String(value)
      }
      return acc
    }, {} as Record<string, string>)

    const formString = new URLSearchParams(unullableData).toString()

    const res = await axios.post<
      EPayPaymentParams,
      AxiosResponse<EPayPaymentResult>
    >(url.toString(), formString)

    if (res.data.code !== 1) {
      if (res.data.msg) {
        throw new Error(res.data.msg)
      }
      throw new Error(JSON.stringify(res.data))
    }

    const result: Pick<EPayPaymentResult, 'payurl' | 'qrcode' | 'urlscheme'> =
      {}

    if (res.data.urlscheme) {
      result.urlscheme = res.data.urlscheme
    }

    if (res.data.payurl) {
      result.payurl = res.data.payurl
    }

    if (res.data.qrcode) {
      result.qrcode = res.data.qrcode
    }

    return result
  }

  public async generateDesktopPaymentLink(
    charge: ChargeCreateParams,
    notifyUrl?: string
  ): Promise<string> {
    let type: EPayType | undefined = undefined

    if (
      charge.channel === 'epay_alipay' ||
      charge.channel === 'epay_cluster_alipay'
    ) {
      type = 'alipay'
    } else {
      type = 'wxpay'
    }
    const notify_url = notifyUrl ?? this.notifyUrl ?? 'http://taobao.com'

    const data: PresignedEPayPaymentParams = {
      pid: this.pid,
      type,
      out_trade_no: charge.outTradeNo,
      notify_url,
      return_url: charge.returnUrl,
      name: charge.title,
      money: (charge.amount / 100).toFixed(2),
      sign_type: 'MD5',
    }

    const finalData: EPayPaymentParams = {
      ...data,
      sign: sign(data, this.key),
    }

    const url = resolveEPaySubmitUrl(this.endpoint)

    for (const [key, value] of Object.entries(finalData)) {
      url.searchParams.set(key, value)
    }

    return url.toString()
  }
}
