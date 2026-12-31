import { describe, expect, it } from 'vitest'
import { findStalePaths, labelsIn, sectionLabelsIn } from './check-docs-settings-paths'

const SECTIONS = new Set(['Preferences', 'Credential groups'])
const LABELS = new Set(['Preferences', 'Authorized apps', 'Integrations', 'Credential groups'])

const stale = (mdx: string, doc = 'apps/docs/content/docs/platform/x.mdx') =>
  findStalePaths(doc, mdx, LABELS, SECTIONS).map(({ path, missing }) => `${path}: ${missing}`)

describe('settings labels', () => {
  it('reads string literals and JSX text as labels, and label/title keys as sections', () => {
    expect(labelsIn("const a = { label: 'Authorized apps' }\n<Tab>Browse access</Tab>")).toEqual([
      'Authorized apps',
      'Browse access',
    ])
    expect(
      sectionLabelsIn("{ label: 'Preferences' }, { key: 'x', title: 'Enterprise' }, desc: 'No'")
    ).toEqual(['Preferences'])
  })
})

describe('docs settings paths', () => {
  it('flags a renamed deeper segment and a first segment that is no settings section', () => {
    expect(
      stale(
        'Open **Settings → Preferences → Privacy**, then **Settings → Inbox → Secrets**.\n' +
          'Or **Settings → Integrations**.'
      )
    ).toEqual([
      'Preferences → Privacy: Privacy',
      'Inbox → Secrets: Inbox,Secrets',
      'Integrations: Integrations',
    ])
  })

  it('flags a sidebar group heading used as a step', () => {
    const sections = new Set(
      sectionLabelsIn("{ key: 'org', title: 'Organization' }, { label: 'Members' }")
    )
    expect(
      findStalePaths(
        'apps/docs/content/docs/platform/x.mdx',
        '**Settings → Organization → Members**',
        new Set(['Members', 'Organization']),
        sections
      ).map(({ missing }) => missing)
    ).toEqual([['Organization']])
  })

  it('accepts current paths, unbolded or other-app paths, and listed third-party paths', () => {
    expect(
      stale(
        '**Settings → Preferences → Authorized apps** → **Revoke**\n' +
          '**Devices → Chrome → Settings → User & browser settings**\n' +
          'System Settings → General → Sharing'
      )
    ).toEqual([])
    expect(
      stale('Open **Settings → API & MCP**.', 'apps/docs/content/docs/search/flow.mdx')
    ).toEqual([])
    expect(stale('Open **Settings → API & MCP**.')).toEqual(['API & MCP: API & MCP'])
  })
})
