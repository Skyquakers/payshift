import express from 'express'
import type { Server } from 'http'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { CCBillProvider } from '../providers/ccbill'
import { PeropayProvider } from '../providers/peropay'
import { StripeProvider } from '../providers/stripe'
import {
  captureEvents,
  closeServer,
  getBaseUrl,
  startPayshift,
  type TestWebhookServer,
} from '../testing/webhook-server'

const ccbillSecret = 'ccbill-webhook-secret'

const newSale = {
  transactionId: '0123456789',
  subscriptionId: '0123456789',
  billedCurrencyCode: '840',
  billedInitialPrice: '10.00',
  'X-outTradeNo': '42',
}

describe('CCBill webhook authentication', function () {
  let server: TestWebhookServer

  beforeAll(async function () {
    server = await startPayshift([
      new CCBillProvider('0000', 'salt', 'flex', ccbillSecret),
    ])
  })

  afterAll(async function () {
    await server.close()
  })

  const postNewSale = async (token?: string) => {
    const url = new URL('/webhooks/ccbill', server.baseUrl)
    url.searchParams.set('eventType', 'NewSaleSuccess')
    if (token !== undefined) {
      url.searchParams.set('token', token)
    }

    return await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newSale),
    })
  }

  test('accepts an event with the webhook secret', async function () {
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await postNewSale(ccbillSecret)

      expect(response.status).toBe(200)
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.amount).toBe(1000)
      expect(capture.events[0]?.outTradeNo).toBe('42')
    } finally {
      capture.stop()
    }
  })

  test.each([
    ['without a token', undefined],
    ['with a wrong token', 'wrong-secret'],
    ['with an empty token', ''],
  ])('rejects an event %s', async function (_name, token) {
    const capture = captureEvents('charge.succeeded', 'invoice.paid')
    try {
      const response = await postNewSale(token)

      expect(response.status).toBe(401)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })

  test('rejects every event when no secret is configured', async function () {
    const unconfigured = await startPayshift([
      new CCBillProvider('0000', 'salt', 'flex'),
    ])
    const capture = captureEvents('charge.succeeded', 'invoice.paid')

    try {
      const url = new URL('/webhooks/ccbill', unconfigured.baseUrl)
      url.searchParams.set('eventType', 'NewSaleSuccess')
      url.searchParams.set('token', '')

      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(newSale),
      })

      expect(response.status).toBe(500)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
      await unconfigured.close()
    }
  })
})

describe('Peropay webhook confirmation', function () {
  const orderId = '1f0c6a52-3f43-4b8e-9d55-7d6a3f1d9a10'
  let apiServer: Server
  let apiStatus: 'pending' | 'paid'
  let server: TestWebhookServer

  beforeAll(async function () {
    const api = express()
    api.get('/orders/:orderId', (req, res) => {
      if (req.params.orderId !== orderId) {
        res.status(404).json({ message: 'not found' })
        return
      }

      res.json({
        id: orderId,
        usdcents: 500,
        status: apiStatus,
        outTradeNo: 'order-7',
      })
    })
    apiServer = await new Promise<Server>((resolve) => {
      const listening = api.listen(0, () => resolve(listening))
    })

    server = await startPayshift([new PeropayProvider(getBaseUrl(apiServer))])
  })

  afterAll(async function () {
    await server.close()
    await closeServer(apiServer)
  })

  const postNotification = async (body: unknown) => {
    return await fetch(`${server.baseUrl}/webhooks/peropay`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  test('uses the order from the Peropay API, not the request body', async function () {
    apiStatus = 'paid'
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await postNotification({
        id: orderId,
        status: 'paid',
        usdcents: 999999,
        outTradeNo: 'order-8',
      })

      expect(response.status).toBe(200)
      expect(capture.events).toHaveLength(1)
      expect(capture.events[0]?.amount).toBe(500)
      expect(capture.events[0]?.outTradeNo).toBe('order-7')
    } finally {
      capture.stop()
    }
  })

  test('rejects a paid notification for an unpaid order', async function () {
    apiStatus = 'pending'
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await postNotification({ id: orderId, status: 'paid' })

      expect(response.status).toBe(400)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })

  test.each([
    ['an unknown order', { id: 'a0000000-0000-0000-0000-000000000000' }, 500],
    ['a path in the order id', { id: '../quote' }, 400],
    ['a missing order id', { status: 'paid' }, 400],
  ])('rejects %s', async function (_name, body, status) {
    apiStatus = 'paid'
    const capture = captureEvents('charge.succeeded')
    try {
      const response = await postNotification(body)

      expect(response.status).toBe(status)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })
})

describe('Stripe webhook authentication', function () {
  test('rejects an unsigned event', async function () {
    const server = await startPayshift([new StripeProvider('sk_test_dummy')], {
      stripeEndpointSecret: 'whsec_test',
    })
    const capture = captureEvents('payment_intent.succeeded', 'invoice.paid')

    try {
      const response = await fetch(`${server.baseUrl}/webhooks/stripe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'payment_intent.succeeded',
          data: { object: {} },
        }),
      })

      expect(response.status).toBe(400)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
      await server.close()
    }
  })
})
