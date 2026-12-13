import { createHash } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EPayProvider,
  parseEPayMoneyCents,
  resolveEPayOrderQueryUrl,
  resolveEPayRootQueryUrl,
} from './epay'

type RequestRecord = {
  method: string
  url: string
}

const startMockEpayServer = async (
  handler: (
    req: RequestRecord,
    res: http.ServerResponse<http.IncomingMessage>
  ) => void
) => {
  const requests: RequestRecord[] = []
  const server = http.createServer((req, res) => {
    const record: RequestRecord = {
      method: req.method ?? 'GET',
      url: req.url ?? '/',
    }
    requests.push(record)
    handler(record, res)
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

const signFields = (fields: Record<string, string>, key: string) => {
  const base = Object.keys(fields)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && fields[k] !== '')
    .sort()
    .map((k) => `${k}=${fields[k]}`)
    .join('&')
  return createHash('md5').update(`${base}${key}`).digest('hex')
}

describe('EPay order query URL resolution and money parsing', function () {
  it('resolves standard api.php and root /query URLs', function () {
    expect(
      resolveEPayOrderQueryUrl('https://pay.example.com/custom/epay').toString()
    ).toBe('https://pay.example.com/custom/epay/api.php')
    expect(
      resolveEPayOrderQueryUrl('https://pay.example.com/mapi.php').toString()
    ).toBe('https://pay.example.com/api.php')
    expect(
      resolveEPayOrderQueryUrl('https://api.example.com/v5/api').toString()
    ).toBe('https://api.example.com/v5/api/api.php')
    expect(
      resolveEPayRootQueryUrl('https://api.example.com/v5/api').toString()
    ).toBe('https://api.example.com/query')
  })

  it('parses exact and trailing-zero money strings into cents', function () {
    expect(parseEPayMoneyCents('12.34')).toBe(1234)
    expect(parseEPayMoneyCents('68.850')).toBe(6885)
    expect(parseEPayMoneyCents('10.0000')).toBe(1000)
    expect(parseEPayMoneyCents('12.345')).toBeNull()
    expect(parseEPayMoneyCents('')).toBeNull()
  })
})

describe('EPayProvider.queryOrder', function () {
  let activeServer: Awaited<ReturnType<typeof startMockEpayServer>> | null = null

  afterEach(async function () {
    if (activeServer) {
      await activeServer.close()
      activeServer = null
    }
  })

  it('accepts a matching paid order from api.php', async function () {
    activeServer = await startMockEpayServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          code: 1,
          pid: '1001',
          out_trade_no: 'order-1',
          trade_no: 'epay-trade-1',
          money: '12.340',
          type: 'alipay',
          status: '1',
        })
      )
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/custom/epay`,
      1001,
      'merchant-secret'
    )
    await expect(
      provider.queryOrder('order-1', {
        amountCents: 1234,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({
      status: 'paid',
      tradeNo: 'epay-trade-1',
    })

    const reqUrl = new URL(activeServer.requests[0].url, activeServer.baseUrl)
    expect(reqUrl.pathname).toBe('/custom/epay/api.php')
    expect(reqUrl.searchParams.get('act')).toBe('order')
    expect(reqUrl.searchParams.get('pid')).toBe('1001')
    expect(reqUrl.searchParams.get('out_trade_no')).toBe('order-1')
  })

  it('accepts numeric payment types and omitted pid on api.php', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1')
      const outTradeNo = reqUrl.searchParams.get('out_trade_no')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(
        JSON.stringify({
          code: 1,
          pid: null,
          out_trade_no: outTradeNo,
          trade_no: `trade-${outTradeNo}`,
          money: '22.000',
          type: outTradeNo === 'order-ali' ? '1' : '2',
          status: 1,
        })
      )
    })

    const provider = new EPayProvider(activeServer.baseUrl, 1001, 'secret')
    await expect(
      provider.queryOrder('order-ali', {
        amountCents: 2200,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({ status: 'paid', tradeNo: 'trade-order-ali' })

    await expect(
      provider.queryOrder('order-wx', {
        amountCents: 2200,
        paymentType: 'wechat',
      })
    ).resolves.toEqual({ status: 'paid', tradeNo: 'trade-order-wx' })

    await expect(
      provider.queryOrder('order-wx', {
        amountCents: 2200,
        paymentType: 'alipay',
      })
    ).rejects.toThrow('different payment type')
  })

  it('handles empty unpaid, populated unpaid, and missing api.php orders', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      const outTradeNo = new URL(req.url, 'http://127.0.0.1').searchParams.get(
        'out_trade_no'
      )
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (outTradeNo === 'empty') {
        res.end(JSON.stringify({ code: 1, status: '0' }))
        return
      }
      if (outTradeNo === 'pending') {
        res.end(
          JSON.stringify({
            code: 1,
            pid: null,
            out_trade_no: 'pending',
            money: '12.34',
            type: 'alipay',
            status: '0',
          })
        )
        return
      }
      res.end(JSON.stringify({ code: -1, msg: '订单不存在' }))
    })

    const provider = new EPayProvider(activeServer.baseUrl, 1001, 'secret')
    await expect(
      provider.queryOrder('empty', { amountCents: 1234, paymentType: 'alipay' })
    ).resolves.toEqual({ status: 'not-found' })
    await expect(
      provider.queryOrder('pending', {
        amountCents: 1234,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({ status: 'pending' })
    await expect(
      provider.queryOrder('missing', {
        amountCents: 1234,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({ status: 'not-found' })
  })

  it('falls back to signed /query when api.php reports missing static resource', async function () {
    const key = 'merchant-secret'
    activeServer = await startMockEpayServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1')
      if (reqUrl.pathname === '/v5/api/api.php') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            code: -1,
            data: {},
            msg: 'No static resource v5/api/api.php.',
          })
        )
        return
      }

      if (reqUrl.pathname === '/query') {
        const expectedReqSign = signFields(
          {
            mch_id: '100746',
            out_trade_no: 'order-zl-1',
          },
          key
        )
        expect(reqUrl.searchParams.get('mch_id')).toBe('100746')
        expect(reqUrl.searchParams.get('out_trade_no')).toBe('order-zl-1')
        expect(reqUrl.searchParams.get('sign')).toBe(expectedReqSign)

        const data = {
          amount: '65.00',
          mch_id: '100746',
          out_trade_no: 'order-zl-1',
          pay_time: '20261214000918',
          status: '1',
          sys_order_no: 'NY20261214000836CFE24AEF0',
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            code: 0,
            data: { ...data, sign: signFields(data, key) },
            msg: 'success',
          })
        )
        return
      }

      res.writeHead(404)
      res.end('Not found')
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api`,
      100746,
      key
    )
    await expect(
      provider.queryOrder('order-zl-1', {
        amountCents: 6500,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({
      status: 'paid',
      tradeNo: 'NY20261214000836CFE24AEF0',
    })

    expect(
      activeServer.requests.map((r) => new URL(r.url, 'http://127.0.0.1').pathname)
    ).toEqual(['/v5/api/api.php', '/query'])
  })

  it('maps /query unpaid and missing order responses on HTTP 404 fallback', async function () {
    activeServer = await startMockEpayServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1')
      if (reqUrl.pathname === '/v5/api/api.php') {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      if (reqUrl.pathname === '/query') {
        const outTradeNo = reqUrl.searchParams.get('out_trade_no')
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(
          JSON.stringify({
            code: -1,
            data: {},
            msg: outTradeNo === 'order-unpaid' ? '订单未支付' : '订单不存在',
          })
        )
        return
      }
      res.writeHead(500)
      res.end()
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api`,
      100746,
      'secret'
    )
    await expect(
      provider.queryOrder('order-unpaid', {
        amountCents: 5200,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({ status: 'pending' })

    await expect(
      provider.queryOrder('order-missing', {
        amountCents: 5200,
        paymentType: 'alipay',
      })
    ).resolves.toEqual({ status: 'not-found' })
  })

  it('rejects /query paid responses with invalid signature, merchant, or amount', async function () {
    const key = 'secret'
    activeServer = await startMockEpayServer((req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1')
      if (reqUrl.pathname === '/v5/api/api.php') {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      const outTradeNo = reqUrl.searchParams.get('out_trade_no') ?? ''
      res.writeHead(200, { 'Content-Type': 'application/json' })
      if (outTradeNo === 'bad-sig') {
        res.end(
          JSON.stringify({
            code: 0,
            data: {
              amount: '65.00',
              mch_id: '100746',
              out_trade_no: 'bad-sig',
              status: '1',
              sys_order_no: 'NY1',
              sign: '00000000000000000000000000000000',
            },
            msg: 'success',
          })
        )
        return
      }
      const data = {
        amount: outTradeNo === 'bad-amount' ? '10.00' : '65.00',
        mch_id: outTradeNo === 'bad-mch' ? '999999' : '100746',
        out_trade_no: outTradeNo,
        status: '1',
        sys_order_no: 'NY2',
      }
      res.end(
        JSON.stringify({
          code: 0,
          data: { ...data, sign: signFields(data, key) },
          msg: 'success',
        })
      )
    })

    const provider = new EPayProvider(
      `${activeServer.baseUrl}/v5/api`,
      100746,
      key
    )
    await expect(
      provider.queryOrder('bad-sig', {
        amountCents: 6500,
        paymentType: 'alipay',
      })
    ).rejects.toThrow('invalid signature')
    await expect(
      provider.queryOrder('bad-mch', {
        amountCents: 6500,
        paymentType: 'alipay',
      })
    ).rejects.toThrow('different merchant')
    await expect(
      provider.queryOrder('bad-amount', {
        amountCents: 6500,
        paymentType: 'alipay',
      })
    ).rejects.toThrow('different amount')
  })
})
