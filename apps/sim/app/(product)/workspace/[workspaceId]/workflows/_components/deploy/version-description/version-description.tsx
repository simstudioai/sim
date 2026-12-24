'use client'

import { useRef, useState } from 'react'
import { AlertDialog } from '@sim/emcn/alert-dialog'
import { Dialog } from '@sim/emcn/dialog'
import { TextAreaField } from '@sim/emcn/field'
import { useUpdateDeploymentVersion } from '@/app/(product)/_lib/data/workflow-deploy'
import { LOCALE } from '@/app/(product)/_lib/shared/time'

/** A high cap that only guards against abuse; the message appears only once it is exceeded. */
const MAX_DESCRIPTION_LENGTH = 50_000

interface VersionDescriptionProps {
  workflowId: string
  version: number
  /** The version as the list names it, such as `v3 · Launch`. */
  versionLabel: string
  currentDescription: string | null | undefined
  onClose: () => void
}

/** A deployment version's description. Leaving with unsaved changes asks first. */
export function VersionDescription({
  workflowId,
  version,
  versionLabel,
  currentDescription,
  onClose,
}: VersionDescriptionProps) {
  const initial = currentDescription || ''
  const [description, setDescription] = useState(initial)
  const [confirmingDiscard, setConfirmingDiscard] = useState(false)
  const updateMutation = useUpdateDeploymentVersion()
  const saved = useRef(false)

  const hasChanges = description.trim() !== initial.trim()
  const isTooLong = description.length > MAX_DESCRIPTION_LENGTH

  const closeAttempt = () => {
    if (updateMutation.isPending) return
    if (hasChanges) setConfirmingDiscard(true)
    else onClose()
  }

  return (
    <>
      <Dialog
        open
        onOpenChange={(next) => {
          if (next) return
          if (saved.current) onClose()
          else closeAttempt()
        }}
        title='Version description'
        description={`${currentDescription ? 'Edit the' : 'Add a'} description for ${versionLabel}`}
        confirmLabel='Save'
        confirmDisabled={!hasChanges || isTooLong}
        submitOnEnter={false}
        onConfirm={async () => {
          if (isTooLong) return false
          await updateMutation.mutateAsync({
            workflowId,
            version,
            description: description.trim() || null,
          })
          saved.current = true
        }}
      >
        <TextAreaField
          label='Description'
          placeholder='Describe the changes in this version'
          value={description}
          onChange={setDescription}
          defaultSize='large'
          error={
            isTooLong
              ? `Description exceeds the ${MAX_DESCRIPTION_LENGTH.toLocaleString(LOCALE)}-character limit (currently ${description.length.toLocaleString(LOCALE)})`
              : undefined
          }
        />
      </Dialog>
      <AlertDialog
        target={confirmingDiscard}
        onClose={() => setConfirmingDiscard(false)}
        title='Unsaved changes'
        description='You have unsaved changes to this description.'
        confirmLabel='Discard'
        pendingLabel='Discarding…'
        onConfirm={() => {
          setConfirmingDiscard(false)
          onClose()
        }}
      />
    </>
  )
}
