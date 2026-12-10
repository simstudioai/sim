import { describe, expect, it } from 'vitest'
import type { DeploymentSetting } from '../packages/deployment-config/src/deployment-settings'
import {
  composeProblems,
  docsProblems,
  envExampleProblems,
  helmAppEnvKeys,
  helmSchemaProblems,
} from './check-deployment-settings'

const SETTINGS: readonly DeploymentSetting[] = [
  { key: 'APP_URL', kind: 'url', services: ['app', 'realtime'], required: true },
  { key: 'AUTH_SECRET', kind: 'secret', services: ['app', 'realtime'], required: true },
  { key: 'DATA_KEY', kind: 'hexKey', services: ['app'], required: true },
  { key: 'EXTRA_ORIGINS', kind: 'list', services: ['app'], required: false },
]

describe('.env examples', () => {
  it('reports a missing setting and a commented-out required one, not a commented optional one', () => {
    const example = 'APP_URL=http://localhost:3000\n# AUTH_SECRET=\n# EXTRA_ORIGINS=a,b\n'
    expect(envExampleProblems('app.env', example, SETTINGS)).toEqual([
      'app.env: required AUTH_SECRET is commented out',
      'app.env: DATA_KEY is missing',
    ])
  })
})

describe('production Compose', () => {
  /** A Compose environment entry, `- KEY=${KEY<op>}`, for a service block. */
  const entry = (key: string, op: string) => `      - ${key}=$\{${key}${op}}`
  const compose = (app: string[], realtime: string[]) =>
    [
      'services:',
      '  simstudio:',
      '    environment:',
      ...app,
      '  realtime:',
      '    environment:',
      ...realtime,
      '  db:',
      '    image: postgres',
      '',
    ].join('\n')

  it('reports a required secret a service does not refuse to start without', () => {
    expect(
      composeProblems(
        compose(
          [entry('AUTH_SECRET', ':?required'), entry('DATA_KEY', ':-')],
          [entry('AUTH_SECRET', ':?required')]
        ),
        SETTINGS
      )
    ).toEqual([
      `docker-compose.prod.yml: simstudio does not require DATA_KEY (use $\{DATA_KEY:?…})`,
    ])
  })

  it('does not count a commented-out entry as required', () => {
    expect(
      composeProblems(
        compose(
          [entry('AUTH_SECRET', ':?x'), `      # ${entry('DATA_KEY', ':?x').trim()}`],
          [entry('AUTH_SECRET', ':?x')]
        ),
        SETTINGS
      )
    ).toEqual([
      `docker-compose.prod.yml: simstudio does not require DATA_KEY (use $\{DATA_KEY:?…})`,
    ])
  })

  it('reports a required variable that is not a required secret, ignoring the database password', () => {
    expect(
      composeProblems(
        compose(
          [
            entry('AUTH_SECRET', ':?x'),
            entry('DATA_KEY', ':?x'),
            entry('POSTGRES_PASSWORD', ':?x'),
          ],
          [entry('AUTH_SECRET', ':?x'), entry('APP_URL', ':?x')]
        ),
        SETTINGS
      )
    ).toEqual([
      'docker-compose.prod.yml: realtime requires APP_URL, which is not a required secret',
    ])
  })
})

describe('Helm schema', () => {
  const values =
    'app:\n  enabled: true\n  env:\n    APP_URL: ""\n    DATA_KEY: ""\n    # A comment\n    AUTH_SECRET: ""\n  envDefaults:\n    OTHER: x\nrealtime:\n  env:\n    EXTRA_ORIGINS: ""\n'

  it('reads only the keys listed under app.env', () => {
    expect([...helmAppEnvKeys(values)]).toEqual(['APP_URL', 'DATA_KEY', 'AUTH_SECRET'])
  })

  it('reports a missing entry and a key whose constraint does not match its kind', () => {
    expect(
      helmSchemaProblems(
        helmAppEnvKeys(values),
        {
          APP_URL: { type: 'string', anyOf: [{ format: 'uri' }, { const: '' }] },
          DATA_KEY: { type: 'string', anyOf: [{ format: 'uri' }, { const: '' }] },
        },
        SETTINGS
      )
    ).toEqual([
      'helm/sim/values.schema.json app.env.AUTH_SECRET is missing',
      'helm/sim/values.schema.json app.env.DATA_KEY must use the pattern ^[0-9a-fA-F]{64}$',
    ])
  })
  it('rejects a constraint another anyOf branch lets anything past', () => {
    expect(
      helmSchemaProblems(
        new Set(['DATA_KEY']),
        { DATA_KEY: { type: 'string', anyOf: [{ pattern: '^[0-9a-fA-F]{64}$' }, {}] } },
        SETTINGS
      )
    ).toEqual([
      'helm/sim/values.schema.json app.env.DATA_KEY must use the pattern ^[0-9a-fA-F]{64}$',
    ])
  })

  it('reports an entry that is not typed as a string', () => {
    expect(helmSchemaProblems(new Set(['AUTH_SECRET']), { AUTH_SECRET: {} }, SETTINGS)).toEqual([
      'helm/sim/values.schema.json app.env.AUTH_SECRET must be of type string',
    ])
  })
})

describe('docs Required table', () => {
  it('reports a required setting the table omits and a row that is not required', () => {
    const page =
      '## Required\n\n| Variable | Description |\n|---|---|\n| `APP_URL` | x |\n| `AUTH_SECRET` | x |\n| `EXTRA_ORIGINS` | x |\n\n## Optional\n\n| `DATA_KEY` | x |\n'
    expect(docsProblems(page, SETTINGS)).toEqual([
      'environment-variables.mdx Required table: DATA_KEY is missing',
      'environment-variables.mdx Required table: EXTRA_ORIGINS is not a required setting',
    ])
  })
})
