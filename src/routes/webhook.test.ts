import { afterEach, describe, expect, test } from 'vitest'
import type { IPaymentProvidable, PayshiftProviderName } from '../common'
import {
  captureEvents,
  startPayshift,
  type TestWebhookServer,
} from '../testing/webhook-server'

const webhookRoutes: [string, string][] = [
  ['POST', '/webhooks/alipay'],
  ['POST', '/webhooks/wechat_pay'],
  ['POST', '/webhooks/stripe'],
  ['GET', '/webhooks/epay'],
  ['POST', '/webhooks/faka'],
  ['POST', '/webhooks/ccbill'],
  ['POST', '/webhooks/peropay'],
]

// Route mounting reads only the provider name.
const providerNamed = (name: PayshiftProviderName): IPaymentProvidable => ({
  name,
})

describe('webhook routes', function () {
  let server: TestWebhookServer | undefined

  afterEach(async function () {
    await server?.close()
    server = undefined
  })

  test('mounts only the routes of configured providers', async function () {
    server = await startPayshift([
      providerNamed('alipay'),
      providerNamed('wechat_pay'),
    ])

    for (const [method, path] of webhookRoutes) {
      const response = await fetch(`${server.baseUrl}${path}`, { method })
      const mounted = path.endsWith('/alipay') || path.endsWith('/wechat_pay')
      if (mounted) {
        expect(response.status, `${method} ${path}`).not.toBe(404)
      } else {
        expect(response.status, `${method} ${path}`).toBe(404)
      }
    }
  })

  test('an unconfigured epay route cannot emit charge.succeeded', async function () {
    const capture = captureEvents('charge.succeeded', 'charge.failed')
    server = await startPayshift([
      providerNamed('alipay'),
      providerNamed('wechat_pay'),
    ])

    try {
      const url = new URL('/webhooks/epay', server.baseUrl)
      url.searchParams.set('pid', '1001')
      url.searchParams.set('trade_no', 'forged')
      url.searchParams.set('out_trade_no', '42')
      url.searchParams.set('type', 'alipay')
      url.searchParams.set('name', 'forged')
      url.searchParams.set('money', '1001.00')
      url.searchParams.set('trade_status', 'TRADE_SUCCESS')

      const response = await fetch(url)

      expect(response.status).toBe(404)
      expect(capture.events).toHaveLength(0)
    } finally {
      capture.stop()
    }
  })

  test('mounts the epay route for an epay cluster', async function () {
    server = await startPayshift([providerNamed('epay_cluster')])

    const epay = await fetch(`${server.baseUrl}/webhooks/epay`)
    const alipay = await fetch(`${server.baseUrl}/webhooks/alipay`, {
      method: 'POST',
    })

    expect(epay.status).not.toBe(404)
    expect(alipay.status).toBe(404)
  })

  test('mounts no webhook route without providers', async function () {
    server = await startPayshift([])

    for (const [method, path] of webhookRoutes) {
      const response = await fetch(`${server.baseUrl}${path}`, { method })
      expect(response.status, `${method} ${path}`).toBe(404)
    }
  })
})
