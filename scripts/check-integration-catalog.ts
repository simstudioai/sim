#!/usr/bin/env bun
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { stripVersionSuffix } from '@sim/utils/string'
/**
 * Verifies the registry-free integration catalog matches the executable block
 * registry fields that deployment availability depends on, and that every
 * block's `docsLink` opens a page the docs site has.
 */
import { LoopTool } from '../apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/loop/loop-config'
import { ParallelTool } from '../apps/sim/app/workspace/[workspaceId]/w/[workflowId]/components/subflows/parallel/parallel-config'
import { BLOCK_REGISTRY } from '../apps/sim/blocks/registry-maps'
import { AuthMode, type BlockConfig } from '../apps/sim/blocks/types'
import {
  INTEGRATION_METADATA,
  type IntegrationMetadata,
} from '../packages/deployment-config/src/integration-metadata'
import integrationsJson from '../packages/deployment-config/src/integrations.json'
import { defaultIntegrationDocsUrl, DOCS_ORIGIN, DOCS_OUTPUT_PATH } from './generate-docs'

type CatalogAuthType = IntegrationMetadata['authType']

interface CatalogEntry {
  type: string
  slug: string
  name: string
  category: string
  integrationType: string
  bgColor: string
  authType: CatalogAuthType
  oauthServiceId?: string
}

function resolveAuthType(block: BlockConfig): CatalogAuthType {
  if (block.authMode === AuthMode.OAuth) return 'oauth'
  if (block.authMode === AuthMode.ApiKey || block.authMode === AuthMode.BotToken) return 'api-key'
  if (block.subBlocks.some((subBlock) => subBlock.type === 'oauth-input')) return 'oauth'
  if (
    block.subBlocks.some((subBlock) => ['apiKey', 'api_key', 'accessToken'].includes(subBlock.id))
  ) {
    return 'api-key'
  }
  if (block.subBlocks.some((subBlock) => subBlock.password)) return 'credentials'
  return 'none'
}

function resolveOAuthServiceId(block: BlockConfig): string | undefined {
  const serviceIds = new Set(
    block.subBlocks
      .filter((subBlock) => subBlock.type === 'oauth-input')
      .map((subBlock) => subBlock.serviceId)
      .filter((serviceId): serviceId is string => Boolean(serviceId))
  )
  if (serviceIds.size > 1) {
    throw new Error(
      `Integration block "${block.type}" declares more than one OAuth service ID: ${[...serviceIds].join(', ')}`
    )
  }
  return serviceIds.values().next().value
}

function expectedEntry(block: BlockConfig): CatalogEntry {
  if (!block.integrationType) {
    throw new Error(`Integration block "${block.type}" is missing integrationType`)
  }
  const authType = resolveAuthType(block)
  const oauthServiceId = resolveOAuthServiceId(block)
  if (authType === 'oauth' && !oauthServiceId) {
    throw new Error(`OAuth integration block "${block.type}" is missing an OAuth service ID`)
  }
  return {
    type: block.type,
    slug: block.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, ''),
    name: block.name,
    category: block.category,
    integrationType: block.integrationType,
    bgColor: block.bgColor,
    authType,
    ...(oauthServiceId ? { oauthServiceId } : {}),
  }
}

function isVisibleIntegration(block: BlockConfig): boolean {
  return block.category === 'tools' && !block.hideFromToolbar && !block.preview
}

/** Whether the docs site has an authored page at a URL path such as `/integrations/slack`. */
function docsPageExists(path: string): boolean {
  const page = join(dirname(DOCS_OUTPUT_PATH), path)
  return existsSync(`${page}.mdx`) || existsSync(join(page, 'index.mdx'))
}

/**
 * Verifies every block's `docsLink` points straight at an authored Sim docs
 * page, not at a redirect. Hidden and superseded blocks count: placed copies
 * still show the link. A `preview` block is skipped, because the generator
 * writes its page only once it is released.
 *
 * A visible integration must link to its own generated page
 * ({@link defaultIntegrationDocsUrl}); the vendor's docs belong on
 * `BlockMeta.url`.
 */
function verifyDocsLinks(): void {
  const issues: string[] = []
  const links: { type: string; docsLink: string }[] = [LoopTool, ParallelTool]
  const previews: string[] = []
  for (const block of Object.values(BLOCK_REGISTRY)) {
    if (block.preview) {
      previews.push(block.type)
      continue
    }
    const ownPage = isVisibleIntegration(block) ? defaultIntegrationDocsUrl(block.type) : undefined
    const docsLink = block.docsLink ?? ownPage
    if (ownPage && docsLink !== ownPage) {
      issues.push(`"${block.type}" links to ${docsLink} instead of its own page ${ownPage}`)
    } else if (docsLink) {
      links.push({ type: block.type, docsLink })
    }
  }

  for (const { type, docsLink } of links) {
    if (!docsLink.startsWith(DOCS_ORIGIN)) {
      issues.push(`"${type}" links outside ${DOCS_ORIGIN}: ${docsLink}`)
    } else if (!docsPageExists(new URL(docsLink).pathname)) {
      issues.push(`"${type}" links to a page that does not exist: ${docsLink}`)
    }
  }

  if (issues.length > 0) {
    throw new Error(
      `Block docs links are broken:\n- ${issues.join('\n- ')}\nFor a new or newly released block, run \`bun run generate:docs\`. Otherwise point docsLink at an existing page under apps/docs/content/docs.`
    )
  }
  process.stdout.write(
    `All ${links.length} block docs links open a page (skipped unreleased: ${previews.join(', ') || 'none'}).\n`
  )
}

function verifyIntegrationCatalog(): void {
  const expected = Object.values(BLOCK_REGISTRY).filter(isVisibleIntegration)
  const expectedBaseTypes = new Map<string, string>()
  for (const block of expected) {
    const baseType = stripVersionSuffix(block.type)
    const existing = expectedBaseTypes.get(baseType)
    if (existing) {
      throw new Error(
        `Visible integration blocks "${existing}" and "${block.type}" share base type "${baseType}"`
      )
    }
    expectedBaseTypes.set(baseType, block.type)
  }

  const actual = integrationsJson.integrations as readonly CatalogEntry[]
  const expectedMetadata = actual.map(
    ({ type, slug, name, authType, oauthServiceId, bgColor, integrationType }) => ({
      type,
      slug,
      name,
      authType,
      ...(oauthServiceId ? { oauthServiceId } : {}),
      bgColor,
      integrationType,
    })
  )
  if (JSON.stringify(INTEGRATION_METADATA) !== JSON.stringify(expectedMetadata)) {
    throw new Error(
      'Integration metadata is stale. Run `bun run generate:docs` and commit the result.'
    )
  }
  const expectedByType = new Map(expected.map((block) => [block.type, expectedEntry(block)]))
  const actualByType = new Map<string, CatalogEntry>()
  const actualSlugs = new Set<string>()
  for (const entry of actual) {
    if (actualByType.has(entry.type)) {
      throw new Error(`Generated integration catalog contains duplicate type "${entry.type}"`)
    }
    if (actualSlugs.has(entry.slug)) {
      throw new Error(`Generated integration catalog contains duplicate slug "${entry.slug}"`)
    }
    actualByType.set(entry.type, entry)
    actualSlugs.add(entry.slug)
  }

  const issues: string[] = []
  for (const [type, entry] of expectedByType) {
    const generated = actualByType.get(type)
    if (!generated) {
      issues.push(`missing generated entry for "${type}"`)
      continue
    }
    for (const field of [
      'name',
      'slug',
      'category',
      'integrationType',
      'bgColor',
      'authType',
      'oauthServiceId',
    ] as const) {
      if (generated[field] !== entry[field]) {
        issues.push(`"${type}" has stale ${field}`)
      }
    }
  }
  for (const type of actualByType.keys()) {
    if (!expectedByType.has(type)) issues.push(`unexpected generated entry for "${type}"`)
  }

  if (issues.length > 0) {
    throw new Error(
      `Generated integration catalog is stale:\n- ${issues.join('\n- ')}\nRun \`bun run generate:docs\` and commit the generated catalog.`
    )
  }
  process.stdout.write(
    `Integration deployment metadata is in sync (${actual.length} integrations).\n`
  )
}

verifyDocsLinks()
verifyIntegrationCatalog()
