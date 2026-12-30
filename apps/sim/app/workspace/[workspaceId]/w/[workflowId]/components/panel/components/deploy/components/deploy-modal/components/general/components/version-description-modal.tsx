'use client'

import { useRef, useState } from 'react'
import {
  chipFieldSurfaceClass,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  cn,
} from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import dynamic from 'next/dynamic'
import { UnsavedChangesModal } from '@/components/unsaved-changes-modal/unsaved-changes-modal'
import { getUserFacingErrorMessage } from '@/lib/api/client/errors'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useUpdateDeploymentVersion } from '@/hooks/queries/deployments'

const RichMarkdownField = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/rich-markdown-field').then(
      (m) => m.RichMarkdownField
    ),
  {
    ssr: false,
    loading: () => <div className={cn('min-h-60', chipFieldSurfaceClass)} />,
  }
)

/** A high cap that only guards against abuse — a counter message appears only when exceeded. */
const MAX_DESCRIPTION_LENGTH = 50_000

interface VersionDescriptionModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  workflowId: string
  version: number
  versionName: string
  currentDescription: string | null | undefined
}

export function VersionDescriptionModal({
  open,
  onOpenChange,
  workflowId,
  version,
  versionName,
  currentDescription,
}: VersionDescriptionModalProps) {
  const { workspaceId } = useWorkflowScope()

  const initialDescriptionRef = useRef(currentDescription || '')
  const [description, setDescription] = useState(initialDescriptionRef.current)
  const [showUnsavedChangesAlert, setShowUnsavedChangesAlert] = useState(false)

  const updateMutation = useUpdateDeploymentVersion()

  const hasChanges = description.trim() !== initialDescriptionRef.current.trim()
  const isTooLong = description.length > MAX_DESCRIPTION_LENGTH

  const handleCloseAttempt = () => {
    if (updateMutation.isPending) {
      return
    }
    if (hasChanges) {
      setShowUnsavedChangesAlert(true)
    } else {
      onOpenChange(false)
    }
  }

  const handleDiscardChanges = () => {
    setShowUnsavedChangesAlert(false)
    setDescription(initialDescriptionRef.current)
    onOpenChange(false)
  }

  const handleSave = () => {
    if (!workflowId || isTooLong) return

    updateMutation.mutate(
      {
        workflowId,
        version,
        description: description.trim() || null,
      },
      {
        onSuccess: () => {
          onOpenChange(false)
        },
      }
    )
  }

  return (
    <>
      <ChipModal
        open={open}
        onOpenChange={(openState) => !openState && handleCloseAttempt()}
        srTitle='Version description'
      >
        <ChipModalHeader onClose={() => handleCloseAttempt()}>Version description</ChipModalHeader>
        <ChipModalBody>
          <ChipModalField
            type='custom'
            title={
              <span>
                {currentDescription ? 'Edit the' : 'Add a'} description for{' '}
                <span className='text-[var(--text-primary)]'>{versionName}</span>
              </span>
            }
            error={
              isTooLong
                ? `Description exceeds the ${formatCount(MAX_DESCRIPTION_LENGTH)}-character limit (currently ${formatCount(description.length)})`
                : undefined
            }
          >
            <RichMarkdownField
              value={description}
              onChange={setDescription}
              minHeight={240}
              maxHeight={420}
              error={isTooLong}
              workspaceId={workspaceId}
              disableTagging
            />
          </ChipModalField>
          <ChipModalError>
            {updateMutation.error &&
              getUserFacingErrorMessage(updateMutation.error, "Couldn't save description")}
          </ChipModalError>
        </ChipModalBody>
        <ChipModalFooter
          onCancel={handleCloseAttempt}
          cancelDisabled={updateMutation.isPending}
          primaryAction={{
            label: updateMutation.isPending ? 'Saving…' : 'Save',
            onClick: handleSave,
            disabled: updateMutation.isPending || !hasChanges || isTooLong,
          }}
        />
      </ChipModal>

      <UnsavedChangesModal
        open={showUnsavedChangesAlert}
        onOpenChange={setShowUnsavedChangesAlert}
        onDiscard={handleDiscardChanges}
      />
    </>
  )
}
