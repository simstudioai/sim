import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  findStalePaths,
  labelsIn,
  SECTION_SOURCE,
  sectionLabelsIn,
} from './check-docs-settings-paths'

const SECTIONS = new Set(['Preferences', 'Credential groups'])
const LABELS = new Set(['Preferences', 'Authorized apps', 'Integrations', 'Credential groups'])

const stale = (mdx: string, doc = 'apps/docs/content/docs/platform/x.mdx') =>
  findStalePaths(doc, mdx, LABELS, SECTIONS).map(({ path, missing }) => `${path}: ${missing}`)

describe('settings labels', () => {
  it('reads string literals and JSX text as labels', () => {
    expect(labelsIn("const a = { label: 'Authorized apps' }\n<Tab>Browse access</Tab>")).toEqual([
      'Authorized apps',
      'Browse access',
    ])
  })

  it('takes sections only from the registries, not group titles or plane chrome', () => {
    expect(
      sectionLabelsIn(
        "export const GROUPS = [\n  { key: 'x', title: 'Enterprise' },\n]\n" +
          "export const CHROME = {\n  account: { label: 'Account' },\n}\n" +
          "const SETTINGS_SECTION_REGISTRY: Entry[] = [\n  { label: 'Preferences', desc: 'No' },\n]\n" +
          "const ORGANIZATION_ONLY_SECTION_ITEMS: Partial<\n  Items\n> = {\n  identity: { label: 'General' },\n}\n" +
          "const AFTER = { label: 'Later' }"
      )
    ).toEqual(['Preferences', 'General'])
    expect(() => sectionLabelsIn("const OTHER = [{ label: 'Preferences' }]")).toThrow(
      'SETTINGS_SECTION_REGISTRY'
    )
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

  it('flags a sidebar group or plane name used as a step, against the real registry', () => {
    const navigation = readFileSync(path.resolve(import.meta.dirname, '..', SECTION_SOURCE), 'utf8')
    const sections = new Set(sectionLabelsIn(navigation))
    const labels = new Set(labelsIn(navigation))
    expect(
      findStalePaths(
        'apps/docs/content/docs/platform/x.mdx',
        '**Settings → Organization → Members**\n**Settings → Personal → Preferences**\n' +
          '**Settings → Credential groups**',
        labels,
        sections
      ).map(({ missing }) => missing)
    ).toEqual([['Organization'], ['Personal']])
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
