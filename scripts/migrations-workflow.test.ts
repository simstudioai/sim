import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const workflow = readFileSync(new URL('../.github/workflows/migrate.yml', import.meta.url), 'utf8')
const step = workflow.match(
  /^ {6}- name: Apply database schema changes\r?\n(?: {8}.*\r?\n)*? {8}run: \|\r?\n((?: {10}.*(?:\r?\n|$)|\r?\n)+)/m
)?.[1]
if (!step) throw new Error('Migration workflow must contain its schema application shell step')
const script = step.replace(/^ {10}/gm, '')

/** Execute the checked-in shell with fake database commands; the host probe runs on the real Bun. */
function runMigration(env: Record<string, string> = {}) {
  return spawnSync(
    'bash',
    [
      '-e',
      '-c',
      `bun() {
          if [ "$2" = -e ]; then command bun "$@"; return; fi
          printf 'COMMAND: %s\n' "$*"
          case "$2" in
            db:push) printf 'ALLOW: %s\n%s\n' "\${SIM_DB_PUSH_ALLOW_HOST-}" "$PUSH_OUTPUT"; return "$PUSH_EXIT" ;;
            ./scripts/migrate.ts) return "$MIGRATE_EXIT" ;;
            *) return 99 ;;
          esac
        }
        ${script}`,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        DATABASE_URL: 'postgresql://example.invalid/unused',
        MIGRATION_DATABASE_URL: '',
        ENVIRONMENT: 'dev',
        PUSH_EXIT: '0',
        PUSH_OUTPUT: 'Changes applied',
        MIGRATE_EXIT: '0',
        ...env,
      },
    }
  )
}

describe('migration workflow exit propagation', () => {
  it('fails when post-schema initialization fails', () => {
    const result = runMigration({
      PUSH_EXIT: '42',
      PUSH_OUTPUT: 'Changes applied\nDATABASE_URL is required to initialize search vectors',
    })
    expect(result.status).toBe(42)
    expect(result.stdout).toContain('DATABASE_URL is required')
  })

  it('propagates a noninteractive Drizzle failure', () => {
    const result = runMigration({
      PUSH_EXIT: '1',
      PUSH_OUTPUT: 'Interactive prompts require a TTY terminal',
    })
    expect(result.status).toBe(1)
  })

  /** push.ts refuses any non-local host the override does not name, which would stop every dev deploy. */
  it('names the dev database host so the push accepts it', () => {
    const result = runMigration({
      DATABASE_URL: 'postgresql://sim:p%40ss@dev-db.example.internal:5432/sim?sslmode=require',
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('ALLOW: dev-db.example.internal\n')
  })

  /** push.ts strips the brackets; cutting the authority at its last colon broke a portless IPv6 host. */
  it('names a dev database IPv6 host whole', () => {
    const result = runMigration({ DATABASE_URL: 'postgresql://sim@[2001:db8::1]/sim' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('ALLOW: [2001:db8::1]\n')
  })

  it.each(['staging', 'production'])(
    'keeps versioned migration failures fatal in %s',
    (environment) => {
      const result = runMigration({ ENVIRONMENT: environment, MIGRATE_EXIT: '44' })
      expect(result.status).toBe(44)
      expect(result.stdout).toContain('COMMAND: run ./scripts/migrate.ts')
      expect(result.stdout).not.toContain('COMMAND: run db:push')
    }
  )

  it('fails before invoking commands when no database URL is configured', () => {
    const result = runMigration({ DATABASE_URL: '' })
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('COMMAND:')
  })
})
