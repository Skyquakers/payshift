import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { CurrencyCode } from '../currency'
import { EPayProvider } from './epay'

type RequestRecord = {
  method: string
  url: string
  body: string
}

const startMockEpayServer = async (
  handler: (
    req: RequestRecord,
    res: http.ServerResponse<http.IncomingMessage>
  ) => void
) => {
  const requests: RequestRecord[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const record: RequestRecord = {
        method: req.method ?? 'GET',
        url: req.url ?? '/',
        body: Buffer.concat(chunks).toString('utf8'),
      }
      requests.push(record)
      handler(record, res)
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })

  const { port } = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      }),
  }
}

const sampleCharge = {
  amount: 1000,
  currency: CurrencyCode.CNY,
  title: 'test order',
  outTradeNo: 'order-123456',
  channel: 'epay_alipay' as const,
  clientIp: '127.0.0.1',
  returnUrl: 'https://shop.example/return',
}

describe('EPayProvider.createPayment', function () {
  let activeServer: Awaited<ReturnType<typeof startMockEpayServer>> | null = null

  afterEach(async function () {
    if (activeServer) {
      await activeServer.close()
      activeServer = null
    }
  })

  it('uses standard mapi.php JSON response without falling back', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          code: 1,
          msg: 'ok',
          trade_no: 'T1',
          payurl: 'https://pay.example/mapi/1',
          qrcode: 'https://pay.example/qr/1',
        })
      )
    })

    const provider = new EPayProvider(activeServer.baseUrl, 10001, 'secret')
    const result = await provider.createPayment(
      sampleCharge,
      'https://shop.example/notify'
    )

    expect(result).toEqual({
      payurl: 'https://pay.example/mapi/1',
      qrcode: 'https://pay.example/qr/1',
    })
    expect(activeServer.requests.map((r) => r.url)).toEqual(['/mapi.php'])
  })

  it('throws standard mapi.php business errors without falling back', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ code: -1, msg: '签名校验失败' }))
    })

    const provider = new EPayProvider(activeServer.baseUrl, 10001, 'secret')
    await expect(
      provider.createPayment(sampleCharge, 'https://shop.example/notify')
    ).rejects.toThrow('签名校验失败')
    expect(activeServer.requests.map((r) => r.url)).toEqual(['/mapi.php'])
  })

  it('falls back to submit.php redirect when mapi.php reports missing static resource', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      if (req.url === '/v5/api/mapi.php') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            code: -1,
            data: {},
            msg: 'No static resource v5/api/mapi.php.',
          })
        )
        return
      }

      if (req.url === '/v5/api/submit.php') {
        res.writeHead(302, {
          Location: 'https://cashier.example/pay?order_id=999',
        })
        res.end()
        return
      }

      res.writeHead(404)
      res.end('not found')
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api`,
      100746,
      'secret'
    )
    const result = await provider.createPayment(
      sampleCharge,
      'https://shop.example/notify'
    )

    expect(result).toEqual({
      payurl: 'https://cashier.example/pay?order_id=999',
    })
    expect(activeServer.requests.map((r) => r.url)).toEqual([
      '/v5/api/mapi.php',
      '/v5/api/submit.php',
    ])
  })

  it('falls back to submit.php on HTTP 404 and resolves relative redirect locations', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      if (req.url === '/v5/api/mapi.php') {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('Not Found')
        return
      }

      res.writeHead(302, { Location: '/cashier/order/42' })
      res.end()
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api`,
      100746,
      'secret'
    )
    const result = await provider.createPayment(
      sampleCharge,
      'https://shop.example/notify'
    )

    expect(result).toEqual({
      payurl: `${activeServer.baseUrl}/cashier/order/42`,
    })
  })

  it('handles direct submit.php redirect endpoints in a single request', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      res.writeHead(302, {
        Location: 'https://cashier.example/direct/1',
      })
      res.end()
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api/submit.php`,
      100746,
      'secret'
    )
    const result = await provider.createPayment(
      sampleCharge,
      'https://shop.example/notify'
    )

    expect(result).toEqual({
      payurl: 'https://cashier.example/direct/1',
    })
    expect(activeServer.requests.map((r) => r.url)).toEqual([
      '/v5/api/submit.php',
    ])
  })

  it('throws plain-text error body from submit.php when no redirect occurs', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' })
      res.end('通道异常')
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api/submit.php`,
      100746,
      'secret'
    )
    await expect(
      provider.createPayment(sampleCharge, 'https://shop.example/notify')
    ).rejects.toThrow('通道异常')
  })
})
