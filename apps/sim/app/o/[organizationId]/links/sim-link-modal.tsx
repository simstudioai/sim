'use client'

import { useId, useState } from 'react'
import { SIM_LINK_NAME_MAX_LENGTH } from '@sim/browser-extension-protocol'
import {
  CheckboxRow,
  ChipModal,
  ChipModalBody,
  ChipModalDescription,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  toast,
} from '@sim/emcn'
import { getUserFacingErrorMessage, isApiClientError } from '@/lib/api/client/errors'
import type { SimLink, SimLinkBody } from '@/lib/api/contracts/sim-links'
import { simLinkUrl } from '@/lib/navigation/paths'
import {
  isVariableSimLinkUrl,
  SIM_LINK_DESCRIPTION_MAX_LENGTH,
  SIM_LINK_VARIABLE,
  simLinkFieldsSchema,
  toSimLinkName,
} from '@/lib/sim-links/validation'
import { SIM_LINK_ACCESS_LABELS } from '@/app/o/[organizationId]/links/columns'
import { copyWithToast } from '@/app/workspace/[workspaceId]/components/row-actions'
import { useCreateSimLink, useUpdateSimLink } from '@/hooks/queries/sim-links'

type Field = 'name' | 'url' | 'defaultUrl' | 'description'

interface SimLinkModalProps {
  organizationId: string
  onClose: () => void
  /** The link being edited; omit to create one. */
  link?: SimLink
  /** Prefills the name of a new link, such as one opened from an unknown sim/ link. */
  initialName?: string
  /** Prefills the destination of a new link, such as a search result's address. */
  initialUrl?: string
  /** Names the organization where no page chrome does, as in the extension's popup. */
  organizationName?: string
  onSaved?: () => void
}

/** Copies the full address of `sim/{name}`, with a toast saying whether it worked. */
export function copySimLink(name: string): Promise<boolean> {
  return copyWithToast(simLinkUrl(window.location.origin, name), 'link')
}

function draftOf(link: SimLink | undefined, initialName = '', initialUrl = ''): SimLinkBody {
  return {
    name: link?.name ?? initialName,
    url: link?.url ?? initialUrl,
    defaultUrl: link?.defaultUrl ?? null,
    description: link?.description ?? '',
    unlisted: link?.unlisted ?? false,
    restrictEdit: link?.restrictEdit ?? false,
  }
}

/** Mount per link (keyed) so each open starts from that link's saved fields. */
export function SimLinkModal({
  organizationId,
  onClose,
  link,
  initialName,
  initialUrl,
  organizationName,
  onSaved,
}: SimLinkModalProps) {
  const create = useCreateSimLink(organizationId)
  const update = useUpdateSimLink(organizationId)
  const mutation = link ? update : create
  const nameTaken = isApiClientError(mutation.error) && mutation.error.status === 409
  const [draft, setDraft] = useState(() => draftOf(link, initialName, initialUrl))
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
  const variable = isVariableSimLinkUrl(draft.url)
  const canManage = link?.canManage ?? true
  const unlistedId = useId()
  const restrictEditId = useId()

  const change = <K extends keyof SimLinkBody>(field: K, value: SimLinkBody[K]) => {
    setDraft((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
    if (mutation.isError) mutation.reset()
  }

  const announceCreated = (name: string) => {
    toast.success('Link created', {
      action: {
        label: 'Copy link',
        onClick: () => void copySimLink(name),
      },
    })
    onClose()
  }

  const save = () => {
    const parsed = simLinkFieldsSchema.safeParse({
      ...draft,
      defaultUrl: variable ? draft.defaultUrl : null,
    })
    if (!parsed.success) {
      setErrors(
        Object.fromEntries(
          parsed.error.issues.map((issue) => [String(issue.path[0]), issue.message])
        )
      )
      return
    }
    if (link) update.mutate({ linkId: link.id, body: parsed.data }, { onSuccess: onClose })
    else
      create.mutate(parsed.data, {
        onSuccess: onSaved ?? (() => announceCreated(parsed.data.name)),
      })
  }

  const missingRequired = !draft.url.trim() || !draft.name.trim()
  const title = link ? `Edit ${link.name}` : 'Create link'
  const [actionLabel, pendingLabel] = link ? ['Save', 'Saving…'] : ['Create', 'Creating…']

  return (
    <ChipModal
      open
      onOpenChange={(open) => !open && onClose()}
      dismissDisabled={mutation.isPending}
      srTitle={title}
    >
      <ChipModalHeader onClose={onClose}>{title}</ChipModalHeader>
      <ChipModalBody>
        {organizationName && (
          <ChipModalDescription>Create this link in {organizationName}</ChipModalDescription>
        )}
        <ChipModalField
          type='input'
          disabled={mutation.isPending}
          title='Destination URL'
          required
          inputType='url'
          placeholder='https://'
          value={draft.url}
          onChange={(value) => change('url', value)}
          error={errors.url}
        />
        {variable && (
          <ChipModalField
            type='input'
            disabled={mutation.isPending}
            title='Default destination'
            inputType='url'
            placeholder='https://'
            value={draft.defaultUrl ?? ''}
            onChange={(value) => change('defaultUrl', value || null)}
            error={errors.defaultUrl}
            hint={`Opens when ${SIM_LINK_VARIABLE} is empty`}
          />
        )}
        <ChipModalField
          type='input'
          disabled={mutation.isPending}
          title='Name'
          required
          placeholder='handbook'
          maxLength={SIM_LINK_NAME_MAX_LENGTH}
          hint={`Opens at sim/${draft.name || 'handbook'}`}
          value={draft.name}
          onChange={(value) => change('name', toSimLinkName(value))}
          error={
            errors.name ??
            (nameTaken
              ? getUserFacingErrorMessage(mutation.error, 'A link with this name already exists')
              : undefined)
          }
        />
        <ChipModalField
          type='input'
          disabled={mutation.isPending}
          title='Description'
          maxLength={SIM_LINK_DESCRIPTION_MAX_LENGTH}
          value={draft.description ?? ''}
          onChange={(value) => change('description', value)}
          error={errors.description}
        />
        <ChipModalField
          type='custom'
          title='Access'
          hint={canManage ? undefined : 'Only the creator or an admin can change access'}
        >
          {(aria) => (
            <div className='flex flex-col'>
              <CheckboxRow
                bleed
                id={unlistedId}
                checked={draft.unlisted}
                aria-describedby={aria['aria-describedby']}
                disabled={!canManage || mutation.isPending}
                onCheckedChange={(checked) => change('unlisted', checked === true)}
              >
                <span className='text-sm text-[var(--text-primary)]'>
                  {SIM_LINK_ACCESS_LABELS.unlisted}
                </span>
              </CheckboxRow>
              <CheckboxRow
                bleed
                id={restrictEditId}
                checked={draft.restrictEdit}
                aria-describedby={aria['aria-describedby']}
                disabled={!canManage || mutation.isPending}
                onCheckedChange={(checked) => change('restrictEdit', checked === true)}
              >
                <span className='text-sm text-[var(--text-primary)]'>
                  {SIM_LINK_ACCESS_LABELS.restrictEdit}
                </span>
              </CheckboxRow>
            </div>
          )}
        </ChipModalField>
        <ChipModalError>
          {mutation.error &&
            !nameTaken &&
            getUserFacingErrorMessage(
              mutation.error,
              link ? "Couldn't save link" : "Couldn't create link"
            )}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: mutation.isPending ? pendingLabel : actionLabel,
          disabled: mutation.isPending || missingRequired,
          disabledReason: missingRequired ? 'Destination URL and name are required' : undefined,
          onClick: save,
        }}
      />
    </ChipModal>
  )
}
