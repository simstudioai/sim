'use client'

import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Wrench } from '@sim/emcn/icons'
import Link from 'next/link'
import { McpIcon } from '@/components/icons'
import { QueryLoadError } from '@/components/resource-states'
import { SettingsList } from '@/components/settings/settings-list'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import type { SecretReferenceResourcePayload } from '@/lib/api/contracts'
import {
  customToolIdParam,
  mcpServerIdParam,
} from '@/app/workspace/[workspaceId]/settings/[section]/search-params'
import { focusBlockParam } from '@/app/workspace/[workspaceId]/w/[workflowId]/search-params'
import { getBlockDisplay } from '@/blocks/display'
import { useSecretReferences } from '@/hooks/queries/credentials'

interface SecretReferencesPanelProps {
  workspaceId: string
  secretName: string
  /**
   * This personal secret is overridden by a workspace variable of the same name. References are
   * name-based, so every `{{name}}` in the workspace resolves to the workspace variable — whose
   * reference map is admin-gated. The owner may still read their own Logs, which is why the view
   * is offered at all, so this tab explains the shadowing instead of asking the API for a map it
   * will refuse.
   */
  shadowed: boolean
}

/**
 * Shown when a capped scan produced nothing to list. Distinct from "not referenced": the scan
 * stopped early, so silence here is absence of evidence, and saying otherwise would invite
 * deleting a key that four blocks past the cap still depend on.
 */
const TRUNCATED_NOTE = 'This secret is referenced in more places than can be listed here'

/** A custom tool and an MCP server can each carry the key more than once, so `id` alone is not a key. */
function resourceKey(resource: SecretReferenceResourcePayload): string {
  return `${resource.kind}:${resource.id}:${resource.field}`
}

/**
 * The workflow, pointed at the block that carries the reference, so the canvas lands on it
 * rather than on its default framing. The target rides in the link itself so it survives a
 * middle-click or a reload, which an in-memory handoff could not.
 */
function blockHref(workspaceId: string, workflowId: string, blockId: string): string {
  return `/workspace/${workspaceId}/w/${workflowId}?${focusBlockParam.key}=${encodeURIComponent(blockId)}`
}

/**
 * The settings page that owns the resource, deep-linked to its detail through the same param
 * that page reads — so a cascade row navigates like a block row instead of dead-ending.
 */
function resourceHref(workspaceId: string, resource: SecretReferenceResourcePayload): string {
  const settings = `/workspace/${workspaceId}/settings`
  return resource.kind === 'mcp-server'
    ? `${settings}/mcp?${mcpServerIdParam.key}=${encodeURIComponent(resource.id)}`
    : `${settings}/custom-tools?${customToolIdParam.key}=${encodeURIComponent(resource.id)}`
}

/**
 * Where one secret is wired in: the blocks that name it as `{{KEY}}`, grouped under their
 * workflow, then the custom tools and MCP servers whose own bodies carry it.
 *
 * The companion to the Logs tab, and the half of the question runs cannot answer — a secret
 * four blocks depend on but nothing has executed yet has an empty trail and a full list here.
 */
export function SecretReferencesPanel({
  workspaceId,
  secretName,
  shadowed,
}: SecretReferencesPanelProps) {
  const references = useSecretReferences({ workspaceId, name: secretName }, !shadowed)
  const { data, isError } = references

  if (shadowed) {
    return <EmptyLine>Overridden by a workspace secret</EmptyLine>
  }

  const loadError = isError && (
    <QueryLoadError query={references} fallback="Couldn't load references" />
  )

  if (isBlockingQueryError(references) || !data) return loadError || null

  if (data.workflows.length === 0 && data.resources.length === 0) {
    return (
      <>
        {loadError}
        <SettingsList
          title='References'
          empty={data.truncated ? TRUNCATED_NOTE : 'No references yet'}
        />
      </>
    )
  }

  return (
    <>
      {loadError}
      {data.workflows.map((workflow) => (
        <SettingsList key={workflow.workflowId} title={workflow.workflowName} empty='No blocks'>
          {workflow.blocks.map((block) => {
            const BlockIcon = getBlockDisplay(block.blockType)?.icon
            return (
              <ActivityRow
                key={block.blockId}
                leading={BlockIcon ? <BlockIcon /> : undefined}
                title={block.blockName}
                detail={block.fieldLabel}
                render={
                  <Link
                    href={blockHref(workspaceId, workflow.workflowId, block.blockId)}
                    prefetch={false}
                  />
                }
              />
            )
          })}
        </SettingsList>
      ))}

      {data.resources.length > 0 && (
        <SettingsList
          title='Custom tools and MCP connections'
          empty='No custom tools or MCP connections'
        >
          {data.resources.map((resource) => (
            <ActivityRow
              key={resourceKey(resource)}
              leading={resource.kind === 'mcp-server' ? <McpIcon /> : <Wrench />}
              title={resource.name}
              detail={resource.field}
              href={resourceHref(workspaceId, resource)}
            />
          ))}
        </SettingsList>
      )}

      {data.truncated && <p className='text-caption text-[var(--text-muted)]'>{TRUNCATED_NOTE}</p>}
    </>
  )
}
