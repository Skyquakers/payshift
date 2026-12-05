import { once } from 'events'
import type { Server } from 'http'
import type { AddressInfo } from 'net'
import type {
  IPaymentProvidable,
  PayshiftEventName,
  PayshiftOptions,
} from '../common'
import { type PayshiftEvent, register, unregister } from '../event-handler'
import { Payshift } from '../payshift'

export type TestWebhookServer = {
  baseUrl: string
  close: () => Promise<void>
}

export const closeServer = async (server: Server) => {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) {
        reject(err)
        return
      }

      resolve()
    })
  })
}

export const getBaseUrl = (server: Server) => {
  const address = server.address() as AddressInfo | null
  if (!address || typeof address === 'string') {
    throw new Error('test server did not bind to a TCP port')
  }

  return `http://127.0.0.1:${address.port}`
}

export const startPayshift = async (
  providers: IPaymentProvidable[],
  options: PayshiftOptions = {}
): Promise<TestWebhookServer> => {
  const payshift = new Payshift(providers, options)
  const server = await payshift.startWebServer('http://127.0.0.1', 0)
  if (!server.listening) {
    await once(server, 'listening')
  }

  return {
    baseUrl: getBaseUrl(server),
    close: () => closeServer(server),
  }
}

// Collects the events that handlers receive, as an application would.
export const captureEvents = (...names: PayshiftEventName[]) => {
  const events: PayshiftEvent[] = []
  const onEvent = async (event: PayshiftEvent) => {
    events.push(event)
  }

  for (const name of names) {
    register(name, onEvent)
  }

  return {
    events,
    stop: () => {
      for (const name of names) {
        unregister(name, onEvent)
      }
    },
  }
}
