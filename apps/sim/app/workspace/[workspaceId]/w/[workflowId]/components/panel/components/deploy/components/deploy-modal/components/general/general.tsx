'use client'

import { lazy, Suspense, useId, useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalHeader,
  ChipSwitch,
  cn,
  Expand,
  Label,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { LoadingStatus } from '@/components/ui/loading-status'
import type { WorkflowDeploymentVersionResponse } from '@/lib/workflows/persistence/utils'
import {
  type ComparePair,
  resolveComparePair,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/compare-pair'
import type { DeployReadiness } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/hooks/use-deploy-readiness'
import { Preview, PreviewWorkflow } from '@/app/workspace/[workspaceId]/w/components/preview'
import { useDeploymentVersionState, useRevertToVersion } from '@/hooks/queries/workflows'
import { useWorkflowRegistry } from '@/stores/workflows/registry/store'
import type { WorkflowState } from '@/stores/workflows/workflow/types'
import { Versions } from './components'
import { formatVersionLabel } from './format-version-label'

const logger = createLogger('GeneralDeploy')

/** The comparison canvas is heavy and rarely opened, so it stays out of the editor's initial bundle. */
const CompareVersionsModal = lazy(() =>
  import('@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/deploy/components/deploy-modal/components/general/components/compare-versions-modal').then(
    (module) => ({ default: module.CompareVersionsModal })
  )
)

interface GeneralDeployProps {
  workflowId: string | null
  deployedState?: WorkflowState | null
  isLoadingDeployedState: boolean
  /** A snapshot is expected but has not arrived — render loading, not "undeployed". */
  isAwaitingSnapshot: boolean
  versions: WorkflowDeploymentVersionResponse[]
  versionsLoading: boolean
  isPromotingVersion: boolean
  deployReadiness: DeployReadiness
  onPromoteToLive: (version: number) => Promise<void>
  onLoadDeploymentComplete: () => void
  onLoadDeploymentError: (message: string | null) => void
}

type PreviewMode = 'active' | 'selected'

/**
 * General deployment tab content displaying live workflow preview and version history.
 */
export function GeneralDeploy({
  workflowId,
  deployedState,
  isLoadingDeployedState,
  isAwaitingSnapshot,
  versions,
  versionsLoading,
  isPromotingVersion,
  deployReadiness,
  onPromoteToLive,
  onLoadDeploymentComplete,
  onLoadDeploymentError,
}: GeneralDeployProps) {
  const expandedPreviewDescriptionId = useId()
  const [comparePair, setComparePair] = useState<ComparePair | null>(null)
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [showActiveDespiteSelection, setShowActiveDespiteSelection] = useState(false)
  const previewMode: PreviewMode =
    selectedVersion !== null && !showActiveDespiteSelection ? 'selected' : 'active'
  const [showLoadDialog, setShowLoadDialog] = useState(false)
  const [showPromoteDialog, setShowPromoteDialog] = useState(false)
  const [showExpandedPreview, setShowExpandedPreview] = useState(false)
  const [versionToLoad, setVersionToLoad] = useState<{
    workflowId: string
    version: number
  } | null>(null)
  const [versionToPromote, setVersionToPromote] = useState<{
    workflowId: string
    version: number
  } | null>(null)
  const handleCompareVersion = (version: number) => {
    setComparePair(resolveComparePair(version, versions))
  }

  const selectedVersionInfo = versions.find((v) => v.version === selectedVersion)
  const versionToPromoteInfo = versions.find((v) => v.version === versionToPromote?.version)
  const versionToLoadInfo = versions.find((v) => v.version === versionToLoad?.version)

  const { data: selectedVersionState } = useDeploymentVersionState(workflowId, selectedVersion)

  const revertMutation = useRevertToVersion()

  const handleSelectVersion = (version: number | null) => {
    setSelectedVersion(version)
    setShowActiveDespiteSelection(false)
  }

  const handleLoadDeployment = (version: number) => {
    if (!workflowId) return
    setVersionToLoad({ workflowId, version })
    setShowLoadDialog(true)
  }

  const handlePromoteToLive = (version: number) => {
    if (!workflowId) return
    setVersionToPromote({ workflowId, version })
    setShowPromoteDialog(true)
  }

  const confirmLoadDeployment = async () => {
    if (!versionToLoad) return
    const target = versionToLoad
    if (!(await deployReadiness.waitUntilReady())) {
      if (
        workflowId !== target.workflowId ||
        useWorkflowRegistry.getState().activeWorkflowId !== target.workflowId
      ) {
        setShowLoadDialog(false)
        setVersionToLoad(null)
        return
      }
      onLoadDeploymentError(deployReadiness.tooltip)
      return
    }
    if (
      workflowId !== target.workflowId ||
      useWorkflowRegistry.getState().activeWorkflowId !== target.workflowId
    ) {
      setShowLoadDialog(false)
      setVersionToLoad(null)
      return
    }

    setShowLoadDialog(false)
    setVersionToLoad(null)
    onLoadDeploymentError(null)

    try {
      await revertMutation.mutateAsync({ workflowId: target.workflowId, version: target.version })
      onLoadDeploymentComplete()
    } catch (error) {
      if (useWorkflowRegistry.getState().activeWorkflowId !== target.workflowId) return
      logger.error('Failed to load deployment:', error)
      onLoadDeploymentError(getErrorMessage(error, `Couldn't load v${target.version}`))
    }
  }

  const confirmPromoteToLive = async () => {
    if (!versionToPromote || isPromotingVersion) return
    const target = versionToPromote

    setShowPromoteDialog(false)
    setVersionToPromote(null)

    if (
      workflowId !== target.workflowId ||
      useWorkflowRegistry.getState().activeWorkflowId !== target.workflowId
    ) {
      return
    }

    try {
      await onPromoteToLive(target.version)
    } catch (error) {
      logger.error('Failed to promote version:', error)
    }
  }

  const workflowToShow =
    previewMode === 'selected' && selectedVersionState ? selectedVersionState : deployedState

  const showToggle = selectedVersion !== null && deployedState

  const hasDeployedData = deployedState && Object.keys(deployedState.blocks || {}).length > 0
  /*
   * `isAwaitingSnapshot` counts as loading. A missing snapshot is not evidence
   * that the workflow is undeployed — it is usually the snapshot not having
   * arrived yet — and treating it as evidence is what rendered "Deploy your
   * workflow to see a preview" directly above a row reading `v1 (live)`.
   */
  const showLoading = (isLoadingDeployedState || isAwaitingSnapshot) && !hasDeployedData

  if (showLoading) {
    return (
      <div className='flex py-8'>
        <LoadingStatus>Loading deployment…</LoadingStatus>
      </div>
    )
  }

  return (
    <>
      <div className='space-y-3'>
        <div>
          <div className='relative mb-2'>
            <Label className='block truncate pl-0.5 text-control font-medium'>
              {previewMode === 'selected' && selectedVersionInfo
                ? formatVersionLabel(selectedVersionInfo.version, selectedVersionInfo.name)
                : 'Live workflow'}
            </Label>
            <div className={cn('absolute top-[-5px] right-0', !showToggle && 'invisible')}>
              <ChipSwitch
                aria-label='Workflow version'
                value={previewMode}
                onChange={(mode) => setShowActiveDespiteSelection(mode === 'active')}
                options={[
                  { value: 'active', label: 'Live' },
                  {
                    value: 'selected',
                    label: selectedVersionInfo
                      ? formatVersionLabel(selectedVersionInfo.version, selectedVersionInfo.name)
                      : `v${selectedVersion}`,
                  },
                ]}
              />
            </div>
          </div>

          <div
            className='relative h-[260px] w-full overflow-hidden rounded-sm border border-[var(--border)]'
            onWheelCapture={(e) => {
              if (e.ctrlKey || e.metaKey) return
              e.stopPropagation()
            }}
          >
            {workflowToShow ? (
              <>
                <div className='size-full cursor-default [&_*]:cursor-default!'>
                  <PreviewWorkflow
                    workflowState={workflowToShow}
                    height='100%'
                    width='100%'
                    isPannable={true}
                    defaultPosition={{ x: 0, y: 0 }}
                    defaultZoom={0.6}
                  />
                </div>
                <Chip
                  aria-label='View preview'
                  type='button'
                  variant='border-shadow'
                  size='sm'
                  iconOnly
                  onClick={() => setShowExpandedPreview(true)}
                  className='absolute right-2 bottom-2 z-10'
                  leftIcon={Expand}
                />
              </>
            ) : (
              <p className='p-3 text-sm text-[var(--text-muted)]'>
                Deploy your workflow to see a preview
              </p>
            )}
          </div>
        </div>

        <div>
          <Label className='mb-2 block pl-0.5 text-control font-medium'>Versions</Label>
          <Versions
            workflowId={workflowId}
            versions={versions}
            versionsLoading={versionsLoading}
            isPromotingVersion={isPromotingVersion}
            selectedVersion={selectedVersion}
            onSelectVersion={handleSelectVersion}
            onPromoteToLive={handlePromoteToLive}
            onLoadDeployment={handleLoadDeployment}
            onCompare={handleCompareVersion}
          />
        </div>
      </div>

      <ChipConfirmModal
        open={showLoadDialog}
        onOpenChange={setShowLoadDialog}
        title='Load deployment'
        text={[
          {
            text: versionToLoadInfo
              ? formatVersionLabel(versionToLoadInfo.version, versionToLoadInfo.name)
              : `v${versionToLoad?.version}`,
            bold: true,
          },
          ' replaces your current workflow',
        ]}
        confirm={{
          label: 'Load deployment',
          onClick: () => void confirmLoadDeployment(),
          pending: revertMutation.isPending,
        }}
      />

      <ChipConfirmModal
        open={showPromoteDialog}
        onOpenChange={setShowPromoteDialog}
        title='Promote to live'
        text={[
          {
            text: versionToPromoteInfo
              ? formatVersionLabel(versionToPromoteInfo.version, versionToPromoteInfo.name)
              : `v${versionToPromote?.version}`,
            bold: true,
          },
          ' becomes the active deployment and serves all API requests',
        ]}
        confirm={{
          label: 'Promote to live',
          onClick: () => void confirmPromoteToLive(),
          variant: 'primary',
          pending: isPromotingVersion,
        }}
      />

      {workflowId && comparePair && (
        <Suspense fallback={null}>
          <CompareVersionsModal
            key={JSON.stringify(comparePair)}
            open
            onOpenChange={(open) => {
              if (!open) setComparePair(null)
            }}
            workflowId={workflowId}
            versions={versions}
            initialBase={comparePair.base}
            initialTarget={comparePair.target}
          />
        </Suspense>
      )}

      {workflowToShow && (
        <ChipModal
          open={showExpandedPreview}
          onOpenChange={setShowExpandedPreview}
          srTitle='Workflow preview'
          aria-describedby={expandedPreviewDescriptionId}
          size='full'
          className='h-[90vh] [&>div]:h-full'
        >
          <ChipModalHeader onClose={() => setShowExpandedPreview(false)}>
            {previewMode === 'selected' && selectedVersionInfo
              ? formatVersionLabel(selectedVersionInfo.version, selectedVersionInfo.name)
              : 'Live workflow'}
          </ChipModalHeader>
          <ChipModalBody fullBleed>
            <p id={expandedPreviewDescriptionId} className='sr-only'>
              Visual preview of the selected workflow version.
            </p>
            <Preview workflowState={workflowToShow} autoSelectLeftmost />
          </ChipModalBody>
        </ChipModal>
      )}
    </>
  )
}
