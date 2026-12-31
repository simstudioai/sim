process.env.DATABASE_URL ??= 'postgres://localhost/test'
process.env.REDIS_URL ??= 'redis://localhost:6379'
process.env.NODE_ENV ??= 'test'
process.env.BETTER_AUTH_SECRET ??= 'test-better-auth-secret-at-least-32-chars'
process.env.INTERNAL_API_SECRET ??= 'test-internal-api-secret-at-least-32-chars'
process.env.NEXT_PUBLIC_APP_URL ??= 'http://localhost:3000'
process.env.ENCRYPTION_KEY ??= '0'.repeat(64)
