import { describe, expect, it } from 'vitest'
import { endpoint, key, pid } from '../../certs/epay/secret'
import { CurrencyCode, EPayProvider, Payshift } from '../index'

const provider = new EPayProvider(endpoint, pid, key, 'http://taobao.com')
const payshift = new Payshift([provider])

describe('EPayProvider', function () {
  it('create payment should return a result', async function () {
    const out_trade_no = 'ALIPfdf1211sdfsd12gfddsgs4'
    const subject = 'abc'
    const body = '234'
    const total_amount = 1
    const { data } = await payshift.createCharge({
      outTradeNo: out_trade_no,
      title: subject,
      description: body,
      amount: total_amount,
      channel: 'epay_alipay',
      currency: CurrencyCode.CNY,
      returnUrl: 'http://taobao.com',
      clientIp: '127.0.0.1',
    })

    expect(data).to.be.an('object')
  })

  it('generate payment link should return a string', async function () {
    const out_trade_no = 'ALIPfdf1211sdfsd12gfddsgs4'
    const subject = 'abc'
    const body = '234'
    const total_amount = 1
    const url = await provider.generateDesktopPaymentLink({
      outTradeNo: out_trade_no,
      title: subject,
      description: body,
      amount: total_amount,
      channel: 'epay_alipay',
      currency: CurrencyCode.CNY,
      returnUrl: 'http://taobao.com',
      clientIp: '127.0.0.1',
    })

    console.log(url)

    expect(url).to.be.an('string')
  })
})
