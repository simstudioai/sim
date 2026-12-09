import { describe, expect, it } from 'vitest'
import { CAPABILITY_RULES, type CapabilityRule } from '@/lib/permission-groups/capabilities'
import {
  DEFAULT_PERMISSION_GROUP_CONFIG,
  type PermissionGroupConfig,
} from '@/lib/permission-groups/fields'

function configWith(overrides: Partial<PermissionGroupConfig>): PermissionGroupConfig {
  return { ...DEFAULT_PERMISSION_GROUP_CONFIG, ...overrides }
}

describe('knowledge capability rules', () => {
  const create = CAPABILITY_RULES['knowledge.create']
  const upload = CAPABILITY_RULES['knowledge.upload']
  const connectors = CAPABILITY_RULES['knowledge.connectors']
  const exportRule = CAPABILITY_RULES['knowledge.export']

  it('withholds creation and upload from their own keys', () => {
    expect(create.deniedBy(configWith({ disableKnowledgeBaseCreation: true }))).toBe(true)
    expect(upload.deniedBy(configWith({ disableKnowledgeBaseFileUpload: true }))).toBe(true)
  })

  it('subsumes the module-wide key, since an operation declares only one capability', () => {
    const hidden = configWith({ hideKnowledgeBaseTab: true })
    expect(create.deniedBy(hidden)).toBe(true)
    expect(upload.deniedBy(hidden)).toBe(true)
  })

  it('reads the connector allow-list as a named set, with null meaning unrestricted', () => {
    expect(connectors.deniedBy(DEFAULT_PERMISSION_GROUP_CONFIG, 'confluence')).toBe(false)

    const narrowed = configWith({ allowedKnowledgeConnectors: ['google_drive'] })
    expect(connectors.deniedBy(narrowed, 'google_drive')).toBe(false)
    expect(connectors.deniedBy(narrowed, 'confluence')).toBe(true)
  })

  it('withholds every connector when the allow-list is emptied rather than cleared', () => {
    const emptied = configWith({ allowedKnowledgeConnectors: [] })
    expect(connectors.deniedBy(emptied, 'google_drive')).toBe(true)
  })

  it('withholds export when the module is hidden', () => {
    expect(exportRule.deniedBy(configWith({ hideKnowledgeBaseTab: true }))).toBe(true)
  })
})

describe('computer use capability rule', () => {
  const computerUse = CAPABILITY_RULES['computer_use.use']

  it('withholds computer use from its own key and from hiding Chat, which issues the actions', () => {
    expect(computerUse.deniedBy(DEFAULT_PERMISSION_GROUP_CONFIG)).toBe(false)
    expect(computerUse.deniedBy(configWith({ disableComputerUse: true }))).toBe(true)
    expect(computerUse.deniedBy(configWith({ hideCopilot: true }))).toBe(true)
  })
})

/**
 * The config keys a rule's decision actually reads. Evaluated against the unrestricted
 * config, where every key is off, `null`, or empty, so no `||` short-circuits past a key
 * and an allowlist is still read before it permits.
 */
function keysReadBy(rule: CapabilityRule): Set<string> {
  const reads = new Set<string>()
  const recording = new Proxy(DEFAULT_PERMISSION_GROUP_CONFIG, {
    get(target, key, receiver) {
      if (typeof key === 'string') reads.add(key)
      return Reflect.get(target, key, receiver)
    },
  })
  if (rule.kind === 'static') rule.deniedBy(recording)
  else rule.deniedBy(recording, 'parameter')
  return reads
}

describe('capability rule config keys', () => {
  it.each(Object.entries(CAPABILITY_RULES))(
    '%s declares exactly the keys its decision reads',
    (_capability, rule: CapabilityRule) => {
      expect(keysReadBy(rule)).toEqual(new Set(rule.configKeys))
    }
  )
})
