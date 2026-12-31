import {
  clearInheritedDatabaseUrls,
  isolateIntegrationWorker,
  readTestDatabaseUrl,
  readTestRedisUrl,
} from '@sim/db/testing/test-infrastructure'

isolateIntegrationWorker()
const redisUrl = readTestRedisUrl()

clearInheritedDatabaseUrls()
Object.assign(process.env, {
  NODE_ENV: 'test',
  SIM_DB_ROLE: 'realtime',
  DATABASE_URL: readTestDatabaseUrl(),
  REDIS_URL: redisUrl,
  NEXT_PUBLIC_APP_URL: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'isolated-realtime-fixture-secret-not-a-real-credential',
  INTERNAL_API_SECRET: 'isolated-realtime-fixture-internal-secret',
  ENCRYPTION_KEY: '0'.repeat(64),
})
