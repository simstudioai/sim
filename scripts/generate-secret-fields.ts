#!/usr/bin/env bun
/**
 * Generates the secret-field manifest `@sim/db` seals stored workflow values by
 * (`packages/db/secret-fields.generated.ts`), from the block registry.
 *
 * Storage cannot import the registry (packages never import apps), so the positions a person types
 * a secret into are recorded here: each block type's `password: true` fields (and their canonical
 * ids), its `tool-input` and `model-fallback-list` fields, each trigger's own `password: true`
 * fields, and the webhook provider-config keys that hold a secret. A field whose value SQL reads by
 * path must never be sealed (SQL would see an envelope), so generation fails when one of those ids
 * would be. It also fails when a trigger's `password: true` field is missing from the
 * provider-config keys, since reads withhold a copied trigger config's secrets by that list.
 *
 * Usage:
 *   bun run scripts/generate-secret-fields.ts
 *   bun run scripts/generate-secret-fields.ts --check
 */
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatGeneratedSource } from './format-generated-source'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(SCRIPT_DIR, '..')
const OUTPUT_PATH = resolve(ROOT, 'packages/db/secret-fields.generated.ts')
const CHECK_MODE = process.argv.includes('--check')

/**
 * Webhook provider-config keys that hold a secret but come from no `password` field: a secret a
 * provider handler writes itself (a signing secret the provider returned, a token Sim generated),
 * or a key a removed trigger left in stored configs. Generation fails when a block uses one of them
 * for a non-secret field, since the config keyed by that field would then be sealed too.
 */
const PROVIDER_WRITTEN_SECRET_KEYS = [
  'authHeaderSecret',
  'developerApiKey',
  'hmacSecret',
  'macSecret',
  'secretToken',
  'signingSecret',
  'verifyToken',
  'webhookSecret',
  'webhookVerifyToken',
] as const

/**
 * Ids SQL reads by path (`->`, `->>`, `jsonb_set`) in a sealed JSON column. Sealing one would hand
 * that SQL an envelope, so none may be a secret position.
 */
const SQL_READ_IDS = new Set([
  'botCredential',
  'bot_user_id',
  'conditions',
  'credentialId',
  'eventType',
  'externalId',
  'externalWebhookCursor',
  'ingressMode',
  'pollBackoffUntil',
  'pollSourceFailures',
  'previousSubscription',
  'routes',
  'subscriptionActivationPending',
  'tableSelector',
  'triggerId',
  'triggerIds',
])

interface RegistrySubBlock {
  id: string
  type: string
  password?: boolean
  canonicalParamId?: string
}

interface BlockSecretFields {
  secretIds: string[]
  toolInputIds: string[]
  fallbackListIds: string[]
}

interface RegistryBlock {
  category?: string
  subBlocks?: RegistrySubBlock[]
  triggers?: { enabled: boolean; available: string[] }
}

async function loadRegistry(): Promise<Record<string, RegistryBlock>> {
  const { BLOCK_REGISTRY } = await import('../apps/sim/blocks/registry-maps')
  return BLOCK_REGISTRY
}

/** Each trigger's `password: true` field ids. */
async function loadTriggerSecretIds(): Promise<Record<string, string[]>> {
  const { getAllTriggers } = await import('../apps/sim/triggers')
  return Object.fromEntries(
    getAllTriggers()
      .map((trigger): [string, string[]] => [
        trigger.id,
        sorted(trigger.subBlocks.filter(({ password }) => password === true).map(({ id }) => id)),
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1))
  )
}

/** Triggers whose block gained a field to pick one later; an older draft of it has no such field. */
const FORMERLY_SELECTORLESS_TRIGGER_IDS = ['microsoftteams_webhook']

/** The triggers of blocks that have no field to pick one, so their drafts may not record it. */
function selectorlessTriggerIds(registry: Record<string, RegistryBlock>): string[] {
  const triggerIds = Object.entries(registry).flatMap(
    ([blockType, { category, subBlocks, triggers }]) => {
      if (category === 'triggers') return [blockType]
      if (!triggers?.enabled || subBlocks?.some(({ id }) => id === 'selectedTriggerId')) return []
      return triggers.available.slice(0, 1)
    }
  )
  return [...triggerIds, ...FORMERLY_SELECTORLESS_TRIGGER_IDS]
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort()

export async function buildSecretFields(): Promise<{
  blocks: Record<string, BlockSecretFields>
  unambiguousSecretIds: string[]
  webhookConfigKeys: string[]
  triggerSecretIds: Record<string, string[]>
  selectorlessTriggerSecretIds: string[][]
}> {
  const registry = await loadRegistry()
  const triggerSecretIds = await loadTriggerSecretIds()
  const blocks: Record<string, BlockSecretFields> = {}
  const allSecretIds = new Set<string>()
  const nonSecretIds = new Set<string>()

  for (const blockType of Object.keys(registry).sort()) {
    const subBlocks = registry[blockType]?.subBlocks ?? []
    const secretIds = sorted(
      subBlocks.flatMap((subBlock) =>
        subBlock.password === true ? [subBlock.id, subBlock.canonicalParamId ?? subBlock.id] : []
      )
    )
    const toolInputIds = sorted(
      subBlocks.filter((subBlock) => subBlock.type === 'tool-input').map((subBlock) => subBlock.id)
    )
    const fallbackListIds = sorted(
      subBlocks
        .filter((subBlock) => subBlock.type === 'model-fallback-list')
        .map((subBlock) => subBlock.id)
    )
    for (const id of secretIds) allSecretIds.add(id)
    for (const subBlock of subBlocks) {
      if (subBlock.password === true) continue
      nonSecretIds.add(subBlock.id)
      if (subBlock.canonicalParamId) nonSecretIds.add(subBlock.canonicalParamId)
    }
    if (secretIds.length + toolInputIds.length + fallbackListIds.length === 0) continue
    blocks[blockType] = { secretIds, toolInputIds, fallbackListIds }
  }

  const unambiguousSecretIds = sorted([...allSecretIds].filter((id) => !nonSecretIds.has(id)))
  const colliding = PROVIDER_WRITTEN_SECRET_KEYS.filter((key) => nonSecretIds.has(key))
  if (colliding.length > 0) {
    throw new Error(
      `Provider-written secret keys that a block also uses for a non-secret field: ${colliding.join(', ')}`
    )
  }
  const webhookConfigKeys = sorted([...unambiguousSecretIds, ...PROVIDER_WRITTEN_SECRET_KEYS])
  const unlisted = sorted(Object.values(triggerSecretIds).flat()).filter(
    (id) => !webhookConfigKeys.includes(id)
  )
  if (unlisted.length > 0) {
    throw new Error(
      `Trigger secret fields missing from the provider-config secret keys: ${unlisted.join(', ')}`
    )
  }
  const unsafe = [...allSecretIds, ...webhookConfigKeys].filter((id) => SQL_READ_IDS.has(id))
  if (unsafe.length > 0) {
    throw new Error(`Secret positions SQL reads by path: ${unsafe.join(', ')}`)
  }
  const selectorlessSets = selectorlessTriggerIds(registry)
    .map((id) => triggerSecretIds[id] ?? [])
    .filter((ids) => ids.length > 0)
  const selectorlessTriggerSecretIds = sorted(selectorlessSets.map((ids) => ids.join())).map(
    (ids) => ids.split(',')
  )
  return {
    blocks,
    unambiguousSecretIds,
    webhookConfigKeys,
    triggerSecretIds,
    selectorlessTriggerSecretIds,
  }
}

function render(manifest: Awaited<ReturnType<typeof buildSecretFields>>): string {
  const list = (values: string[]) => `[${values.map((value) => `'${value}'`).join(', ')}]`
  const key = (value: string) => (/^[A-Za-z_$][\w$]*$/.test(value) ? value : `'${value}'`)
  const blocks = Object.entries(manifest.blocks)
    .map(
      ([blockType, fields]) =>
        `  ${key(blockType)}: { secretIds: ${list(fields.secretIds)}, toolInputIds: ${list(fields.toolInputIds)}, fallbackListIds: ${list(fields.fallbackListIds)} },`
    )
    .join('\n')
  const triggers = Object.entries(manifest.triggerSecretIds)
    .map(([triggerId, ids]) => `  ${key(triggerId)}: ${list(ids)},`)
    .join('\n')

  return `/**
 * Generated by \`bun run generate:secret-fields\` from the block registry; do not edit.
 * See scripts/generate-secret-fields.ts.
 */

/** Where a block type's stored values may hold a typed secret. */
export interface BlockSecretFields {
  /** \`password: true\` sub-block ids and their canonical param ids. */
  readonly secretIds: readonly string[]
  /** \`tool-input\` sub-block ids, whose tools' params follow each tool block's own secret ids. */
  readonly toolInputIds: readonly string[]
  /** \`model-fallback-list\` sub-block ids, whose rows carry an \`apiKey\`. */
  readonly fallbackListIds: readonly string[]
}

/** Secret positions by block type; a type with none is absent. */
export const BLOCK_SECRET_FIELDS: Readonly<Record<string, BlockSecretFields>> = {
${blocks}
}

/**
 * Ids that are a secret field in every block declaring them, so a value stored under one is a
 * secret whatever its block. A column that does not store the block type (\`workflow_blocks.sub_blocks\`)
 * seals by these; the rest are sealed where the block type is known.
 */
export const UNAMBIGUOUS_SECRET_IDS: readonly string[] = ${list(manifest.unambiguousSecretIds)}

/**
 * Webhook provider-config keys that hold a secret: the unambiguous secret ids (a trigger's config
 * is keyed by its sub-block ids) and the secrets provider handlers write themselves.
 */
export const WEBHOOK_CONFIG_SECRET_KEYS: readonly string[] = ${list(manifest.webhookConfigKeys)}

/**
 * The secret fields each registered trigger declares, which a person types into. A trigger with none
 * is listed empty, so it is told apart from an id that names no trigger.
 */
export const TRIGGER_SECRET_IDS: Readonly<Record<string, readonly string[]>> = {
${triggers}
}

/**
 * The secret fields of each trigger whose block has, or once had, no field to pick a trigger, one set
 * per distinct trigger. A draft of such a block may record no trigger at all.
 */
export const SELECTORLESS_TRIGGER_SECRET_IDS: readonly (readonly string[])[] = [
${manifest.selectorlessTriggerSecretIds.map((ids) => `  ${list(ids)},`).join('\n')}
]
`
}

async function main(): Promise<void> {
  const generated = formatGeneratedSource(render(await buildSecretFields()), OUTPUT_PATH, ROOT)
  if (CHECK_MODE) {
    const current = await readFile(OUTPUT_PATH, 'utf8').catch(() => '')
    if (current !== generated) {
      console.error(
        '✗ packages/db/secret-fields.generated.ts is stale; run `bun run generate:secret-fields`'
      )
      process.exit(1)
    }
    console.log('✓ secret-field manifest is current')
    return
  }
  await writeFile(OUTPUT_PATH, generated)
}

if (import.meta.main) await main()
