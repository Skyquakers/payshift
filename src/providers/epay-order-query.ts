import axios, { AxiosResponse } from 'axios'
import { createHash, timingSafeEqual } from 'crypto'

const EPAY_SIGN_PATTERN = /^[a-f0-9]{32}$/i

const signQueryParams = (params: Record<string, string>, key: string): string => {
  const phrase = Object.keys(params)
    .filter((name) => name !== 'sign' && name !== 'sign_type' && params[name] !== '')
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&')

  return createHash('md5').update(`${phrase}${key}`).digest('hex')
}

const verifyQueryParamsSign = (
  params: Record<string, string>,
  key: string
): boolean => {
  const received = params.sign
  if (!key || !received || !EPAY_SIGN_PATTERN.test(received)) {
    return false
  }

  const expected = Buffer.from(signQueryParams(params, key), 'hex')
  return timingSafeEqual(expected, Buffer.from(received.toLowerCase(), 'hex'))
}

const DEFAULT_EPAY_ORDER_QUERY_TIMEOUT_MS = 5_000

export type EPayOrderQueryPaymentType = 'alipay' | 'wechat' | 'wxpay'

export type EPayOrderQueryResult =
  | {
      status: 'paid'
      tradeNo: string
    }
  | {
      status: 'pending' | 'not-found'
    }

export interface EPayOrderQueryOptions {
  amountCents?: number
  paymentType?: EPayOrderQueryPaymentType
  timeoutMs?: number
}

export interface EPayOrderQueryTarget {
  endpoint: string
  pid: number
  key: string
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === 'object' && value !== null
}

const readString = (value: unknown): string | null => {
  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value)
  }

  return null
}

export const parseEPayMoneyCents = (value: unknown): number | null => {
  const money = readString(value)
  if (!money) {
    return null
  }

  const match = /^(\d+)(?:\.(\d+))?$/.exec(money)
  if (!match) {
    return null
  }

  const whole = Number(match[1])
  const fractional = match[2] ?? ''
  // Some EPay instances serialize exact cent amounts with extra trailing zeros.
  if (/[^0]/.test(fractional.slice(2))) {
    return null
  }

  const centsFraction = fractional.slice(0, 2).padEnd(2, '0')
  const cents = whole * 100 + Number(centsFraction)
  return Number.isSafeInteger(cents) ? cents : null
}

const getExpectedEPayTypes = (
  paymentType: EPayOrderQueryPaymentType
): string[] => {
  if (paymentType === 'alipay') {
    return ['alipay', '1']
  }

  return ['wechat', 'wechat_pay', 'wxpay', '2']
}

const isMissingQueryEndpoint = (
  status: number,
  message: string | null
): boolean => {
  if (status === 404 || status === 405) {
    return true
  }

  return Boolean(message && /no static resource|not found|404/i.test(message))
}

const isOrderMissingResponse = (
  code: number,
  message: string | null
): boolean => {
  if (code === -1) {
    return true
  }

  if (!message) {
    return false
  }

  const normalized = message.toLowerCase()
  return normalized.includes('不存在') || normalized.includes('not exist')
}

const isOrderUnpaidMessage = (message: string | null): boolean => {
  if (!message) {
    return false
  }

  const normalized = message.toLowerCase()
  return normalized.includes('未支付') || normalized.includes('unpaid')
}

const isEmptyUnpaidOrderResponse = (
  payload: Record<string, unknown>
): boolean => {
  return (
    String(payload.status) === '0' &&
    readString(payload.pid) === null &&
    readString(payload.trade_no) === null &&
    readString(payload.out_trade_no) === null &&
    readString(payload.money) === null
  )
}

export const resolveEPayOrderQueryUrl = (endpoint: string): URL => {
  const url = new URL(endpoint)
  const segments = url.pathname.split('/')
  const lastSegment = segments.filter(Boolean).pop()

  if (lastSegment?.endsWith('.php')) {
    segments[segments.length - 1] = 'api.php'
    url.pathname = segments.join('/')
  } else if (url.pathname === '/' || url.pathname === '') {
    url.pathname = '/api.php'
  } else {
    url.pathname = `${url.pathname.replace(/\/$/, '')}/api.php`
  }

  url.search = ''
  url.hash = ''
  return url
}

export const resolveEPayRootQueryUrl = (endpoint: string): URL => {
  return new URL('/query', endpoint)
}

const verifyFallbackResponseSign = (
  data: Record<string, unknown>,
  key: string
): boolean => {
  const serialized: Record<string, string> = {}
  for (const [fieldName, value] of Object.entries(data)) {
    const str = readString(value)
    if (str !== null) {
      serialized[fieldName] = str
    }
  }

  return verifyQueryParamsSign(serialized, key)
}

const parseJsonPayload = (res: AxiosResponse<unknown>): unknown => {
  if (typeof res.data === 'string') {
    try {
      return JSON.parse(res.data)
    } catch {
      return null
    }
  }

  return res.data
}

const queryEPayRootOrder = async (
  target: EPayOrderQueryTarget,
  outTradeNo: string,
  options: EPayOrderQueryOptions,
  timeoutMs: number
): Promise<EPayOrderQueryResult> => {
  const url = resolveEPayRootQueryUrl(target.endpoint)
  const params = {
    mch_id: String(target.pid),
    out_trade_no: outTradeNo,
  }
  const sign = signQueryParams(params, target.key)
  url.searchParams.set('mch_id', params.mch_id)
  url.searchParams.set('out_trade_no', params.out_trade_no)
  url.searchParams.set('sign', sign)

  const response = await axios.get<unknown>(url.toString(), {
    headers: {
      'Cache-Control': 'no-cache',
    },
    timeout: timeoutMs,
    validateStatus: () => true,
  })
  if (response.status < 200 || response.status >= 300) {
    throw new Error(
      `Epay fallback order query returned HTTP ${response.status}`
    )
  }

  const payload = parseJsonPayload(response)
  if (!isRecord(payload)) {
    throw new Error('Epay fallback order query returned an invalid response')
  }

  const code = Number(payload.code)
  const message = readString(payload.msg)
  if (code !== 0) {
    if (isOrderUnpaidMessage(message)) {
      return { status: 'pending' }
    }

    if (
      message &&
      (message.toLowerCase().includes('不存在') ||
        message.toLowerCase().includes('not exist'))
    ) {
      return { status: 'not-found' }
    }

    throw new Error(
      `Epay fallback order query failed with code ${
        Number.isFinite(code) ? code : 'unknown'
      }`
    )
  }

  if (!isRecord(payload.data)) {
    throw new Error(
      'Epay fallback order query returned an invalid data payload'
    )
  }

  const data = payload.data
  if (!verifyFallbackResponseSign(data, target.key)) {
    throw new Error('Epay fallback order query returned an invalid signature')
  }

  if (readString(data.mch_id) !== String(target.pid)) {
    throw new Error('Epay order query returned a different merchant')
  }

  if (readString(data.out_trade_no) !== outTradeNo) {
    throw new Error('Epay order query returned a different order')
  }

  if (
    options.amountCents !== undefined &&
    parseEPayMoneyCents(data.amount) !== options.amountCents
  ) {
    throw new Error('Epay order query returned a different amount')
  }

  const paymentType = readString(data.type)?.toLowerCase()
  if (
    options.paymentType &&
    paymentType &&
    !getExpectedEPayTypes(options.paymentType).includes(paymentType)
  ) {
    throw new Error('Epay order query returned a different payment type')
  }

  if (String(data.status) !== '1') {
    return { status: 'pending' }
  }

  const tradeNo = readString(data.sys_order_no) ?? readString(data.trade_no)
  if (!tradeNo) {
    throw new Error('Paid Epay order response is missing its trade number')
  }

  return {
    status: 'paid',
    tradeNo,
  }
}

export const queryEPayOrder = async (
  target: EPayOrderQueryTarget,
  outTradeNo: string,
  options: EPayOrderQueryOptions = {}
): Promise<EPayOrderQueryResult> => {
  const timeoutMs = options.timeoutMs ?? DEFAULT_EPAY_ORDER_QUERY_TIMEOUT_MS
  const startedAt = Date.now()
  const url = resolveEPayOrderQueryUrl(target.endpoint)
  url.searchParams.set('act', 'order')
  url.searchParams.set('pid', String(target.pid))
  url.searchParams.set('key', target.key)
  url.searchParams.set('out_trade_no', outTradeNo)

  const response = await axios.get<unknown>(url.toString(), {
    headers: {
      'Cache-Control': 'no-cache',
    },
    timeout: timeoutMs,
    validateStatus: () => true,
  })

  if (isMissingQueryEndpoint(response.status, null)) {
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt))
    return await queryEPayRootOrder(target, outTradeNo, options, remainingMs)
  }

  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Epay order query returned HTTP ${response.status}`)
  }

  const payload = parseJsonPayload(response)
  if (!isRecord(payload)) {
    throw new Error('Epay order query returned an invalid response')
  }

  const code = Number(payload.code)
  const message = readString(payload.msg)
  if (code !== 1) {
    if (isMissingQueryEndpoint(response.status, message)) {
      const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt))
      return await queryEPayRootOrder(target, outTradeNo, options, remainingMs)
    }

    if (isOrderMissingResponse(code, message)) {
      return { status: 'not-found' }
    }

    throw new Error(
      `Epay order query failed with code ${
        Number.isFinite(code) ? code : 'unknown'
      }`
    )
  }

  // Some EPay-compatible instances report an unknown order as a successful
  // query containing an unpaid status and otherwise empty order fields.
  if (isEmptyUnpaidOrderResponse(payload)) {
    return { status: 'not-found' }
  }

  const isPaid = String(payload.status) === '1'
  const returnedMerchant = readString(payload.pid)
  // Some live EPay instances return `pid: null` even on paid order queries
  // after authenticating our `pid` + `key` query parameters. Still reject any
  // non-empty `pid` that does not match the queried merchant.
  if (returnedMerchant !== null && returnedMerchant !== String(target.pid)) {
    throw new Error('Epay order query returned a different merchant')
  }

  if (readString(payload.out_trade_no) !== outTradeNo) {
    throw new Error('Epay order query returned a different order')
  }

  if (
    options.amountCents !== undefined &&
    parseEPayMoneyCents(payload.money) !== options.amountCents
  ) {
    throw new Error('Epay order query returned a different amount')
  }

  if (options.paymentType) {
    const paymentType = readString(payload.type)?.toLowerCase()
    if (
      !paymentType ||
      !getExpectedEPayTypes(options.paymentType).includes(paymentType)
    ) {
      throw new Error('Epay order query returned a different payment type')
    }
  }

  if (!isPaid) {
    return { status: 'pending' }
  }

  const tradeNo = readString(payload.trade_no)
  if (!tradeNo) {
    throw new Error('Paid Epay order response is missing its trade number')
  }

  return {
    status: 'paid',
    tradeNo,
  }
}
