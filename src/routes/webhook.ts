import bodyParser from 'body-parser'
import { raw, Router } from 'express'
import type { PayshiftProviderName } from '../common'
import { onAlipayEvent } from '../controllers/webhook-alipay'
import { onCCBillEvent } from '../controllers/webhook-ccbill'
import { onEPayEvent } from '../controllers/webhook-epay'
import { onFakaEvent } from '../controllers/webhook-faka'
import { onPeropayEvent } from '../controllers/webhook-peropay'
import { onStripeEvent } from '../controllers/webhook-stripe'
import { onWechatPayEvent } from '../controllers/webhook-wechatpay'

type WebhookRoute =
  | 'alipay'
  | 'wechat_pay'
  | 'stripe'
  | 'epay'
  | 'faka'
  | 'ccbill'
  | 'peropay'

// Providers without an entry (paypal, ngenius) have no webhook route.
const webhookRouteByProvider: Partial<
  Record<PayshiftProviderName, WebhookRoute>
> = {
  alipay: 'alipay',
  wechat_pay: 'wechat_pay',
  stripe: 'stripe',
  epay: 'epay',
  epay_cluster: 'epay',
  order2faka: 'faka',
  ccbill: 'ccbill',
  peropay: 'peropay',
}

// Mount a webhook route only for a provider that the caller configured. A
// route of an unconfigured provider would accept events that no configured
// credential can verify.
export const createWebhookRouter = function (
  providerNames: Iterable<PayshiftProviderName>
): Router {
  const routes = new Set<WebhookRoute>()
  for (const providerName of providerNames) {
    const route = webhookRouteByProvider[providerName]
    if (route) {
      routes.add(route)
    }
  }

  const router = Router()

  if (routes.has('alipay')) {
    router.post(
      '/alipay',
      bodyParser.urlencoded({ extended: false }),
      onAlipayEvent
    )
  }
  if (routes.has('wechat_pay')) {
    router.post(
      '/wechat_pay',
      bodyParser.raw({ type: 'application/json' }),
      onWechatPayEvent
    )
  }
  if (routes.has('stripe')) {
    router.post('/stripe', raw({ type: 'application/json' }), onStripeEvent)
  }
  if (routes.has('epay')) {
    router.get('/epay', onEPayEvent)
  }
  if (routes.has('faka')) {
    router.post(
      '/faka',
      bodyParser.raw({ type: 'application/json' }),
      onFakaEvent
    )
  }
  if (routes.has('ccbill')) {
    router.post(
      '/ccbill',
      bodyParser.raw({ type: 'application/json' }),
      onCCBillEvent
    )
  }
  if (routes.has('peropay')) {
    router.post('/peropay', bodyParser.json(), onPeropayEvent)
  }

  return router
}
