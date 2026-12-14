import type { Server as HttpServer } from 'http'
import { createLogger } from '@sim/logger'
import { parseOriginList } from '@sim/utils/url'
import { createAdapter } from '@socket.io/redis-adapter'
import { createClient, type RedisClientType } from 'redis'
import { Server } from 'socket.io'
import { redisTlsSocketOptions } from '@/config/redis-tls'
import { env, isProd } from '@/env'

const logger = createLogger('SocketIOConfig')

/** Socket.IO ping timeout - how long to wait for pong before considering connection dead */
const PING_TIMEOUT_MS = 60000
/** Socket.IO ping interval - how often to send ping packets */
const PING_INTERVAL_MS = 25000
/**
 * Accommodates the existing 5 MiB collaborative-document boundary plus Yjs and Socket.IO framing.
 * This remains a transport safety hatch, not a product-sized text limit.
 */
const MAX_HTTP_BUFFER_SIZE = 8 * 1024 * 1024

let adapterPubClient: RedisClientType | null = null
let adapterSubClient: RedisClientType | null = null

/** Origins the Socket.IO server admits: the app URL, TRUSTED_ORIGINS (and its deprecated alias), and localhost dev servers outside production. */
export function getAllowedOrigins(): string[] {
  const allowedOrigins = [
    ...parseOriginList(env.NEXT_PUBLIC_APP_URL),
    ...(isProd ? [] : ['http://localhost:3000', 'http://localhost:3001']),
    ...parseOriginList(env.TRUSTED_ORIGINS, (value) =>
      logger.warn('Ignoring invalid entry in TRUSTED_ORIGINS', { value })
    ),
    ...parseOriginList(env.ALLOWED_ORIGINS, (value) =>
      logger.warn('Ignoring invalid entry in ALLOWED_ORIGINS (deprecated; use TRUSTED_ORIGINS)', {
        value,
      })
    ),
  ]

  logger.info('Socket.IO CORS configuration:', { allowedOrigins })

  return allowedOrigins
}

/**
 * Create and configure a Socket.IO server instance.
 * Attaches the Redis adapter for cross-pod broadcasting.
 */
export async function createSocketIOServer(httpServer: HttpServer): Promise<Server> {
  const allowedOrigins = getAllowedOrigins()

  const io = new Server(httpServer, {
    cors: {
      origin: allowedOrigins,
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Cookie', 'socket.io'],
      credentials: true,
    },
    transports: ['websocket', 'polling'],
    allowEIO3: true,
    pingTimeout: PING_TIMEOUT_MS,
    pingInterval: PING_INTERVAL_MS,
    maxHttpBufferSize: MAX_HTTP_BUFFER_SIZE,
    cookie: {
      name: 'io',
      path: '/',
      httpOnly: true,
      sameSite: 'none',
      secure: isProd,
    },
  })

  logger.info('Configuring Socket.IO Redis adapter...')

  const redisOptions = {
    url: env.REDIS_URL,
    socket: {
      ...redisTlsSocketOptions(env.REDIS_URL, env.REDIS_TLS_SERVERNAME),
      reconnectStrategy: (retries: number) => {
        if (retries > 10) {
          logger.error('Redis adapter reconnection failed after 10 attempts')
          return new Error('Redis adapter reconnection failed')
        }
        const delay = Math.min(retries * 100, 3000)
        logger.warn(`Redis adapter reconnecting in ${delay}ms (attempt ${retries})`)
        return delay
      },
    },
  }

  // Create separate clients for pub and sub (recommended for reliability)
  adapterPubClient = createClient(redisOptions)
  adapterSubClient = createClient(redisOptions)

  adapterPubClient.on('error', (err) => {
    logger.error('Redis adapter pub client error:', err)
  })

  adapterSubClient.on('error', (err) => {
    logger.error('Redis adapter sub client error:', err)
  })

  adapterPubClient.on('ready', () => {
    logger.info('Redis adapter pub client ready')
  })

  adapterSubClient.on('ready', () => {
    logger.info('Redis adapter sub client ready')
  })

  await Promise.all([adapterPubClient.connect(), adapterSubClient.connect()])

  io.adapter(createAdapter(adapterPubClient, adapterSubClient))

  logger.info('Socket.IO Redis adapter connected - cross-pod broadcasting enabled')

  logger.info('Socket.IO server configured with:', {
    allowedOrigins: allowedOrigins.length,
    transports: ['websocket', 'polling'],
    pingTimeout: PING_TIMEOUT_MS,
    pingInterval: PING_INTERVAL_MS,
    maxHttpBufferSize: MAX_HTTP_BUFFER_SIZE,
    cookieSecure: isProd,
    corsCredentials: true,
  })

  return io
}

/**
 * Clean up Redis adapter connections.
 * Call this during graceful shutdown.
 */
export async function shutdownSocketIOAdapter(): Promise<void> {
  const closePromises: Promise<void>[] = []

  if (adapterPubClient) {
    closePromises.push(
      adapterPubClient.quit().then(() => {
        logger.info('Redis adapter pub client closed')
        adapterPubClient = null
      })
    )
  }

  if (adapterSubClient) {
    closePromises.push(
      adapterSubClient.quit().then(() => {
        logger.info('Redis adapter sub client closed')
        adapterSubClient = null
      })
    )
  }

  if (closePromises.length > 0) {
    await Promise.all(closePromises)
    logger.info('Socket.IO Redis adapter shutdown complete')
  }
}
