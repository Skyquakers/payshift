import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { EPayClusterProvider } from '../providers/epay-cluster'
import { EPayProvider, signNotify } from '../providers/epay'
import {
  captureEvents,
  startPayshift,
  type TestWebhookServer,
} from '../testing/webhook-server'

const pid = 102830944611328
const key = 'test-merchant-key'
const otherPid = 2001
const otherKey = 'other-merchant-key'

const notification = (overrides: Record<string, string> = {}) => ({
  pid: String(pid),
  trade_no: 'X2069733050232999936',
  out_trade_no: '6a3bb4baa8cbbf227b1730af',
  type: 'wxpay',
  name: 'giftcard o 6a3bb4baa8cbbf227b1730af',
  money: '20.48',
  trade_status: 'TRADE_SUCCESS',
  ...overrides,
})

const signed = (params: Record<string, string>, signKey = key) => ({
  ...params,
  sign: signNotify(params, signKey),
  sign_type: 'MD5',
})

describe('EPay Webhooks', function () {
  let server: TestWebhookServer

  beforeAll(async function () {
    server = await startPayshift([
      new EPayClusterProvider([
        new EPayProvider('https://epay.example', pid, key),
        new EPayProvider('https://other-epay.example', otherPid, otherKey),
      ]),
    ])
  })

  afterAll(async function () {
    await server.close()
  })

  const notify = async (params: Record<string, string>) => {
    const url = new URL('/webhooks/epay', server.baseUrl)
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value)
    }

    return await fetch(url)
  }

  const expectRejected = async (
    params: Record<string, string>,
    status = 401
  ) => {
    const capture = captureEvents('charge.succeeded', 'charge.failed')
    try {
      const response = await notify(params)
      expect(response.status).toBe(status)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  }

  test('accepts a signed callback without param', async function () {
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await notify(signed(notification()))

      expect(response.status).toBe(200)
      expect(await response.text()).toBe('success')
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.provider).toBe('epay')
      expect(capture.events[0]?.outTradeNo).toBe('6a3bb4baa8cbbf227b1730af')
      expect(capture.events[0]?.amount).toBe(2048)
      expect(capture.events[0]?.tradeNo).toBe('X2069733050232999936')
    } finally {
      capture.stop()
    }
  })

  test('accepts a signed callback with param and an upper-case sign', async function () {
    const capture = captureEvents('charge.succeeded')
    try {
      const params = signed(
        notification({
          param: JSON.stringify({ notify_url: 'https://shop.example/n' }),
          money: '0.29',
        })
      )
      const response = await notify({
        ...params,
        sign: params.sign.toUpperCase(),
      })

      expect(response.status).toBe(200)
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.amount).toBe(29)
    } finally {
      capture.stop()
    }
  })

  test('verifies with the key of the matching cluster instance', async function () {
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await notify(
        signed(notification({ pid: String(otherPid) }), otherKey)
      )

      expect(response.status).toBe(200)
      expect(capture.events).toHaveLength(1)
    } finally {
      capture.stop()
    }
  })

  test('emits charge.failed for a signed unsuccessful callback', async function () {
    const capture = captureEvents('charge.succeeded', 'charge.failed')
    try {
      const response = await notify(
        signed(notification({ trade_status: 'TRADE_CLOSED' }))
      )

      expect(response.status).toBe(200)
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.name).toBe('charge.failed')
    } finally {
      capture.stop()
    }
  })

  test('rejects an unsigned callback', async function () {
    await expectRejected(notification())
  })

  test('rejects a callback with a forged sign', async function () {
    await expectRejected({
      ...notification(),
      sign: 'd5b8e12f9e391a1cd48257ac117b873a',
      sign_type: 'MD5',
    })
  })

  test('rejects a callback signed with another key', async function () {
    await expectRejected(signed(notification(), 'attacker-key'))
  })

  test('rejects a callback whose signed pid is not configured', async function () {
    await expectRejected(signed(notification({ pid: '3003' })))
  })

  test('rejects a callback signed by another configured instance', async function () {
    await expectRejected(signed(notification(), otherKey))
  })

  test('rejects a changed amount after signing', async function () {
    await expectRejected({
      ...signed(notification()),
      money: '1001.00',
    })
  })

  test('rejects an unsupported sign type', async function () {
    await expectRejected({
      ...signed(notification()),
      sign_type: 'RSA',
    })
  })

  test('rejects a repeated query parameter', async function () {
    const params = signed(notification())
    const url = new URL('/webhooks/epay', server.baseUrl)
    for (const [name, value] of Object.entries(params)) {
      url.searchParams.set(name, value)
    }
    url.searchParams.append('money', '1001.00')

    const capture = captureEvents('charge.succeeded', 'charge.failed')
    try {
      const response = await fetch(url)
      expect(response.status).toBe(400)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })

  test('accepts a signed callback with trailing zeros in money', async function () {
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await notify(
        signed(notification({ money: '10.0000' }))
      )

      expect(response.status).toBe(200)
      expect(await response.text()).toBe('success')
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.amount).toBe(1000)
    } finally {
      capture.stop()
    }
  })

  test('rejects a signed callback with non-zero sub-cent digits', async function () {
    await expectRejected(signed(notification({ money: '10.005' })), 400)
  })

  test('rejects a signed callback with a negative amount', async function () {
    await expectRejected(signed(notification({ money: '-1412.00' })), 400)
  })
})

describe('EPay Webhooks without a usable key', function () {
  test('rejects every callback when the key is empty', async function () {
    const server = await startPayshift([
      new EPayProvider('https://epay.example', pid, ''),
    ])
    const capture = captureEvents('charge.succeeded', 'charge.failed')

    try {
      const params = signed(notification(), '')
      const url = new URL('/webhooks/epay', server.baseUrl)
      for (const [name, value] of Object.entries(params)) {
        url.searchParams.set(name, value)
      }

      const response = await fetch(url)

      expect(response.status).toBe(401)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
      await server.close()
    }
  })
})
