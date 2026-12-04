import { describe, expect, it } from 'vitest'
import { dataStoreEndpoints } from '@/lib/self-check/targets'

describe('dataStoreEndpoints', () => {
  it('lists every database endpoint @sim/db may open: primary, every pool, and process-role replicas', () => {
    expect(
      dataStoreEndpoints({
        DATABASE_URL: 'postgresql://u:p@primary.internal:5432/sim',
        DATABASE_REPLICA_URL: 'postgresql://u:p@replica.internal/sim',
        DATABASE_URL_SEARCH: 'postgresql://u:p@search-bouncer.internal:6432/sim',
        DATABASE_URL_AUTH: 'postgresql://u:p@auth-bouncer.internal:6432/sim',
        DATABASE_REPLICA_URL_TRIGGER: 'postgresql://u:p@[fd00::7]:5433/sim',
        REDIS_URL: 'rediss://cache.internal:6380',
      })
    ).toEqual(
      expect.arrayContaining([
        { kind: 'database', host: 'primary.internal', port: 5432 },
        { kind: 'database', host: 'replica.internal', port: 5432 },
        { kind: 'database', host: 'search-bouncer.internal', port: 6432 },
        { kind: 'database', host: 'auth-bouncer.internal', port: 6432 },
        { kind: 'database', host: 'fd00::7', port: 5433 },
        { kind: 'redis', host: 'cache.internal', port: 6380 },
      ])
    )
  })

  it('ignores a replica override for a pool @sim/db never reads one for', () => {
    expect(
      dataStoreEndpoints({
        DATABASE_URL: 'postgresql://u:p@db.internal/sim',
        DATABASE_REPLICA_URL_EXEC: 'postgresql://u:p@unused.internal/sim',
      })
    ).toEqual([{ kind: 'database', host: 'db.internal', port: 5432 }])
  })

  it('lists an endpoint shared by several variables once', () => {
    expect(
      dataStoreEndpoints({
        DATABASE_URL: 'postgresql://u:p@db.internal:5432/sim',
        DATABASE_URL_WEB: 'postgresql://other:p@db.internal/sim_web',
        DATABASE_REPLICA_URL: 'postgresql://u:p@db.internal:5432/sim',
      })
    ).toEqual([{ kind: 'database', host: 'db.internal', port: 5432 }])
  })

  it('skips unset and unparsable values', () => {
    expect(dataStoreEndpoints({ DATABASE_URL: 'not a url', REDIS_URL: undefined })).toEqual([])
  })
})
