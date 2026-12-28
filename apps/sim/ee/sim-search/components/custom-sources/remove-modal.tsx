'use client'

import { ChipConfirmModal, toast } from '@sim/emcn'
import { useRemoveCustomSource } from '@/ee/sim-search/hooks/custom-sources'

interface RemoveCustomSourceModalProps {
  organizationId: string
  source: { sourceId: string; name: string }
  onClose: () => void
  onRemoved: () => void
}

export function RemoveCustomSourceModal({
  organizationId,
  source,
  onClose,
  onRemoved,
}: RemoveCustomSourceModalProps) {
  const remove = useRemoveCustomSource(organizationId)
  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open && !remove.isPending) onClose()
      }}
      title={`Remove ${source.name}?`}
      text="Sim stops using this source and disconnects everyone's accounts. This can't be undone."
      confirm={{
        label: 'Remove source',
        variant: 'destructive',
        pending: remove.isPending,
        onClick: () =>
          remove.mutate(source.sourceId, {
            onSuccess: onRemoved,
            onError: (error) => toast.error(error.message),
          }),
      }}
    />
  )
}
