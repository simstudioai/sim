'use client'

import { ActivityRow } from '@sim/emcn/activity-row'
import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { FailureNotice, InlineNotice } from '@sim/emcn/status'
import { ToggleGroup } from '@sim/emcn/toggle-group'
import { SettingsList } from '@/app/(product)/_components/settings-parts/settings-list'
import {
  FieldStack,
  Muted,
  RowStack,
} from '@/app/(product)/_components/settings-parts/settings-parts'
import {
  SettingsRow,
  SettingsSection,
} from '@/app/(product)/_components/settings-parts/settings-section'
import { CheckboxTree } from '@/app/(product)/_components/workspace/settings/sections/forks/fork-checkbox-tree'
import { MappingKind } from '@/app/(product)/_components/workspace/settings/sections/forks/fork-mappings'
import styles from '@/app/(product)/_components/workspace/settings/sections/forks/forks.module.css'
import { copyKindNode } from '@/app/(product)/_components/workspace/settings/sections/forks/resource-nodes'
import {
  buildWebhookTriggerUrl,
  type ForkCopyableUnmapped,
  type ForkDirection,
  type ForkSyncController,
  type ForkTriggerMapping,
  forkBlockerResolution,
  forkSyncBlockerReasonFor,
} from '@/app/(product)/_lib/data/forks'

/** Copyable kinds in the fork picker's order and labels; files nest by folder. */
const COPYABLE_KIND_SECTIONS: ReadonlyArray<{
  kind: ForkCopyableUnmapped['kind']
  label: string
}> = [
  { kind: 'file', label: 'Files' },
  { kind: 'table', label: 'Tables' },
  { kind: 'knowledge-base', label: 'Knowledge bases' },
  { kind: 'custom-tool', label: 'Custom tools' },
  { kind: 'skill', label: 'Skills' },
  { kind: 'mcp-server', label: 'MCP servers' },
]

/** The trigger choice that mints a fresh URL; sent as `adoptPath: null`. */
const NEW_TRIGGER_URL_VALUE = '__new_trigger_url__'

function CopyKinds({
  controller,
  byKind,
}: {
  controller: ForkSyncController
  byKind: ReadonlyMap<ForkCopyableUnmapped['kind'], ForkCopyableUnmapped[]>
}) {
  const trees = COPYABLE_KIND_SECTIONS.map((section) => {
    const candidates = byKind.get(section.kind)
    if (!candidates || candidates.length === 0) return null
    const node = copyKindNode(
      section.kind,
      section.label,
      candidates.map((candidate) => ({
        id: candidate.sourceId,
        label: candidate.label,
        folderId: candidate.parentId,
        folderName: candidate.parentLabel,
      })),
      section.kind === 'file'
    )
    return (
      <CheckboxTree
        key={section.kind}
        nodes={[node]}
        isSelected={(id) => controller.copySelected.has(`${section.kind}:${id}`)}
        onToggle={(ids, checked) =>
          controller.toggleCopyKeys(
            ids.map((id) => `${section.kind}:${id}`),
            checked
          )
        }
        disabled={controller.submitting || !controller.comparisonReady}
      />
    )
  })
  return <div className={styles.kinds}>{trees}</div>
}

/**
 * An arriving trigger's URL: take over one retiring in the same target workflow, keeping its
 * external caller working, or mint a new one. A trigger that already serves a URL keeps it.
 */
function TriggerMappingRow({
  controller,
  mapping,
}: {
  controller: ForkSyncController
  mapping: ForkTriggerMapping
}) {
  const decidable = mapping.ownPath === null && mapping.adoptablePaths.length > 0
  const pathOwners = controller.triggerPathOwnersFor(mapping.sourceBlockId)
  // The resolved choice: a path another row claimed first is not this row's to show.
  const chosen = controller.triggerChoiceFor(mapping.sourceBlockId)
  const resultingPath = mapping.ownPath ?? (chosen === '' ? null : chosen)
  const label = `${mapping.blockName} in ${mapping.workflowName}`
  return (
    <SettingsRow
      label={label}
      description={
        resultingPath
          ? buildWebhookTriggerUrl(resultingPath)
          : 'Gets a new URL on sync — register it with the calling service afterwards'
      }
    >
      {decidable ? (
        <Menu
          label={`URL for ${label}`}
          options={[
            ...mapping.adoptablePaths.map((path) => {
              const owner = pathOwners.get(path)
              const base =
                mapping.adoptablePaths.length === 1
                  ? 'Keep existing URL'
                  : `Keep …${path.slice(-12)}`
              return {
                value: path,
                label: owner ? `${base} · taken by ${owner}` : base,
                disabled: owner !== undefined,
              }
            }),
            { value: NEW_TRIGGER_URL_VALUE, label: 'Generate new URL' },
          ]}
          value={chosen === '' ? NEW_TRIGGER_URL_VALUE : chosen}
          onValueChange={(value) =>
            controller.setTriggerAdoption(
              mapping.sourceBlockId,
              value === NEW_TRIGGER_URL_VALUE ? '' : value
            )
          }
        />
      ) : (
        <Muted>Unchanged</Muted>
      )}
    </SettingsRow>
  )
}

interface ForkSyncViewProps {
  controller: ForkSyncController
  onDirectionChange: (direction: ForkDirection) => void
}

/**
 * The parent edge's sync as page sections: the direction, the deployed workflows it changes, each
 * resource kind's mappings behind its status, trigger URLs, what to copy, and any reference that
 * blocks the sync. The header's Sync commits it after the overwrite confirmation.
 */
export function ForkSyncView({ controller, onDirectionChange }: ForkSyncViewProps) {
  const detailsError = controller.errorMessage ?? controller.diffErrorMessage
  const headsUp =
    controller.mcpReauthCount > 0 ||
    controller.inlineSecretCount > 0 ||
    controller.triggerUrlChanges.length > 0
  // Unsynced workflows are named where they can be re-selected: this workspace's Synced workflows
  // on push for its own, the other workspace's for its.
  const pushing = controller.direction === 'push'
  const excludedRows = [
    ...(pushing ? controller.excludedSourceWorkflows : controller.excludedTargetWorkflows).map(
      (name) => ({ name, note: 'Not synced' })
    ),
    ...(pushing ? controller.excludedTargetWorkflows : controller.excludedSourceWorkflows).map(
      (name) => ({ name, note: `Not synced in "${controller.otherWorkspaceName}"` })
    ),
  ]
  const busy = controller.saving || controller.submitting

  return (
    <>
      <SettingsSection title='Sync direction'>
        <SettingsRow
          label='Direction'
          description={
            pushing
              ? `Push this workspace's deployed workflows to "${controller.otherWorkspaceName}", overwriting it`
              : `Pull deployed workflows from "${controller.otherWorkspaceName}", overwriting this workspace`
          }
        >
          <ToggleGroup
            label='Sync direction'
            value={controller.direction}
            holdOnReselect
            options={[
              { value: 'push', label: 'Push', disabled: busy },
              { value: 'pull', label: 'Pull', disabled: busy },
            ]}
            onSelect={onDirectionChange}
          />
        </SettingsRow>
      </SettingsSection>

      {detailsError && <FailureNotice message={detailsError} />}

      {controller.hasDiff && (
        <SettingsList
          title='Deployed workflows'
          empty={
            pushing
              ? `No deployed workflows to push to ${controller.otherWorkspaceName}`
              : `No deployed workflows in ${controller.otherWorkspaceName} to pull`
          }
        >
          {controller.workflowChanges.map((change) => (
            <ActivityRow
              key={change.action === 'archive' ? change.targetWorkflowId : change.sourceWorkflowId}
              density='comfortable'
              readOnly
              title={
                change.currentName === change.otherName
                  ? change.currentName
                  : `${change.currentName} → ${change.otherName}`
              }
            />
          ))}
          {excludedRows.map(({ name, note }, index) => (
            <ActivityRow
              key={`excluded:${name}:${index}`}
              density='comfortable'
              readOnly
              title={name}
              detail={note}
            />
          ))}
        </SettingsList>
      )}

      {headsUp && (
        <SettingsSection title='Heads up'>
          <FieldStack>
            {controller.mcpReauthCount > 0 && (
              <InlineNotice
                intent='warning'
                message={`${controller.mcpReauthCount} MCP server(s) use OAuth and must be re-authorized in the target workspace.`}
              />
            )}
            {controller.inlineSecretCount > 0 && (
              <InlineNotice
                intent='warning'
                message={`${controller.inlineSecretCount} inline secret(s) can't be auto-mapped — set them in the target workspace.`}
              />
            )}
            {controller.triggerUrlChanges.map((change) => (
              <InlineNotice
                key={`${change.workflowName}:${change.path}`}
                intent='warning'
                title={`A webhook URL in ${change.workflowName} stops being served — anything calling it will stop working.`}
                message={buildWebhookTriggerUrl(change.path)}
              />
            ))}
          </FieldStack>
        </SettingsSection>
      )}

      {/* Each kind's mappings are fields, so they keep the settings card. */}
      {controller.hasMapping &&
        (controller.groups.length === 0 ? (
          <SettingsList
            title='Mappings'
            empty="This workspace's deployed workflows have no mappable references"
          />
        ) : (
          <SettingsSection title='Mappings'>
            <FieldStack>
              {controller.groups.map((group) => {
                const summary = controller.kindSummaries.find((item) => item.kind === group.kind)
                if (!summary) return null
                return (
                  <MappingKind
                    key={group.kind}
                    controller={controller}
                    group={group}
                    summary={summary}
                  />
                )
              })}
            </FieldStack>
          </SettingsSection>
        ))}

      {controller.triggerMappings.length > 0 && (
        <SettingsSection title={`Trigger URLs in ${controller.targetWorkspaceName}`}>
          {controller.triggerMappings.map((mapping) => (
            <TriggerMappingRow
              key={mapping.sourceBlockId}
              controller={controller}
              mapping={mapping}
            />
          ))}
        </SettingsSection>
      )}

      {controller.hasVisibleCopyables && (
        <SettingsSection title='Copy resources'>
          <FieldStack>
            {controller.referencedByKind.size > 0 && (
              <div className={styles.group}>
                <CopyKinds controller={controller} byKind={controller.referencedByKind} />
              </div>
            )}
            {controller.unreferencedByKind.size > 0 && (
              <div className={styles.group}>
                {controller.referencedByKind.size > 0 && <Muted>Not used by any workflow</Muted>}
                <CopyKinds controller={controller} byKind={controller.unreferencedByKind} />
              </div>
            )}
          </FieldStack>
        </SettingsSection>
      )}

      {controller.blockingRefs.length > 0 && (
        <SettingsList
          title='Blocking sync'
          empty='No blocking references yet'
          actions={
            controller.droppableBlockerCount > 1 ? (
              <Button iconLeft='I105' onClick={controller.dropAllDeletedRefs}>
                Drop all deleted
              </Button>
            ) : undefined
          }
        >
          {controller.blockingRefs.map((ref, index) => {
            const dropKey = `${ref.kind}:${ref.sourceId}`
            const uses = controller.blockingUsesByResource.get(dropKey) ?? 1
            const resolution = forkBlockerResolution(ref, controller.targetWorkspaceName)
            // A custom block loses nothing: it keeps invoking the SOURCE environment's block.
            const description =
              ref.kind === 'custom-block'
                ? `in ${ref.workflowName} ${resolution ?? ''}`
                : `would lose ${ref.fieldLabel} in ${ref.workflowName}${resolution ? ` — ${resolution}` : ''}`
            // One Drop per RESOURCE: the sync clears every field naming it, so later rows say so.
            const droppable = forkSyncBlockerReasonFor(ref) === 'source-deleted'
            const ownsDrop = controller.firstBlockingRowForResource.get(dropKey) === index
            return (
              <ActivityRow
                key={`${ref.targetWorkflowId}:${ref.blockId}:${ref.kind}:${ref.sourceId}:${ref.fieldLabel}:${index}`}
                density='comfortable'
                readOnly
                title={ref.blockLabel}
                detail={description}
                textMetadata={droppable && !ownsDrop ? 'Same reference' : undefined}
                actions={
                  droppable && ownsDrop ? (
                    <Button
                      iconLeft='I105'
                      onClick={() => controller.toggleDroppedRef(ref.kind, ref.sourceId, true)}
                    >
                      {uses > 1 ? `Drop from ${uses} fields` : 'Drop'}
                    </Button>
                  ) : undefined
                }
              />
            )
          })}
        </SettingsList>
      )}

      {controller.dependentClears.length > 0 && (
        <RowStack>
          <SettingsList title='Will be cleared' empty='No cleared references yet'>
            {controller.dependentClears.map((ref, index) => {
              const dropped = controller.droppedRefs.has(`${ref.kind}:${ref.sourceId}`)
              return (
                <ActivityRow
                  key={`${ref.targetWorkflowId}:${ref.blockId}:${ref.kind}:${ref.sourceId}:${ref.fieldLabel}:${index}`}
                  density='comfortable'
                  readOnly
                  title={ref.blockLabel}
                  detail={`will lose ${ref.fieldLabel} in ${ref.workflowName}`}
                  textMetadata={dropped ? 'Dropped' : undefined}
                  actions={
                    dropped ? (
                      <Button
                        iconLeft='I055'
                        onClick={() => controller.toggleDroppedRef(ref.kind, ref.sourceId, false)}
                      >
                        Undo
                      </Button>
                    ) : undefined
                  }
                />
              )
            })}
          </SettingsList>
          <Muted>Re-pick these in the target after the sync</Muted>
        </RowStack>
      )}
    </>
  )
}
