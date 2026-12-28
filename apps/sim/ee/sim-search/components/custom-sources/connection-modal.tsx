'use client'

import { useState } from 'react'
import {
  Chip,
  ChipInput,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  SecretInput,
} from '@sim/emcn'
import { Plus, X } from '@sim/emcn/icons'
import { generateId } from '@sim/utils/id'
import { isApiClientError } from '@/lib/api/client/errors'
import type {
  CustomSourceConnectionBody,
  CustomSourceDetail,
} from '@/lib/api/contracts/custom-search-sources'
import { useInspectCustomSource, useSaveCustomSource } from '@/ee/sim-search/hooks/custom-sources'

const MAX_HEADERS = 10

interface HeaderRow {
  id: string
  name: string
  value: string
  /** The value is stored and never shown; leaving it blank keeps it. */
  saved: boolean
}

/** The sign-in service found at `url`, which the admin sees before anything is saved. */
interface SignIn {
  url: string
  authorizationServer: string
  requiresClient: boolean
  redirectUrl: string
}

interface CustomSourceConnectionModalProps {
  organizationId: string
  source: CustomSourceDetail | null
  onClose: () => void
  onSaved: (result: { sourceId: string; reconnect: boolean }) => void
}

/** Adds a server, or changes how a source connects to it. */
export function CustomSourceConnectionModal({
  organizationId,
  source,
  onClose,
  onSaved,
}: CustomSourceConnectionModalProps) {
  const inspect = useInspectCustomSource(organizationId)
  const save = useSaveCustomSource(organizationId)
  const [name, setName] = useState(source?.name ?? '')
  const [url, setUrl] = useState(source?.url ?? '')
  const [headers, setHeaders] = useState<HeaderRow[]>(() =>
    (source?.headerNames ?? []).map((header) => ({
      id: generateId(),
      name: header,
      value: '',
      saved: true,
    }))
  )
  const [signIn, setSignIn] = useState<SignIn | null>(
    source && {
      url: source.url,
      authorizationServer: source.authorizationServer,
      /** Not known until the service is checked. Saving without a client it needs is refused. */
      requiresClient: false,
      redirectUrl: source.redirectUrl,
    }
  )
  const [configVersion] = useState(source?.configVersion ?? 0)
  const [showClient, setShowClient] = useState(Boolean(source?.oauthClientId))
  const [clientId, setClientId] = useState(source?.oauthClientId ?? '')
  const [clientSecret, setClientSecret] = useState('')

  const pending = inspect.isPending || save.isPending
  const confirmed = signIn?.url === url.trim() ? signIn : null
  const clientVisible = confirmed !== null && (showClient || confirmed.requiresClient)
  const nextClientId = clientVisible ? clientId.trim() : ''
  const keepsSecret =
    source?.hasOauthClientSecret === true &&
    nextClientId === (source.oauthClientId ?? '') &&
    confirmed?.authorizationServer === source.authorizationServer
  const secretWithoutClient = clientVisible && Boolean(clientSecret) && !nextClientId
  /** Saved header values were given for one host, so another needs them typed again. */
  const keepsHeaders =
    !source || !confirmed || new URL(source.url).origin === new URL(confirmed.url).origin
  const headerMissing = headers.some((header) => header.saved && !header.value && !keepsHeaders)
  const error = save.error ?? inspect.error
  const complete =
    Boolean(name.trim() && url.trim()) &&
    (!confirmed?.requiresClient || Boolean(nextClientId)) &&
    !secretWithoutClient &&
    !headerMissing &&
    headers.every((header) => header.name.trim() && (header.value || header.saved))

  const close = () => {
    if (!pending) onClose()
  }
  const edited = () => {
    inspect.reset()
    save.reset()
  }
  const setHeader = (id: string, change: Partial<HeaderRow>) => {
    edited()
    setHeaders((rows) => rows.map((row) => (row.id === id ? { ...row, ...change } : row)))
  }

  const findSignIn = () => {
    save.reset()
    inspect.mutate(url.trim(), {
      onSuccess: (found) => {
        setUrl(found.url)
        setSignIn(found)
      },
    })
  }
  const submit = () => {
    if (!confirmed) return
    const connection: CustomSourceConnectionBody = {
      name: name.trim(),
      url: confirmed.url,
      authorizationServer: confirmed.authorizationServer,
      headers: headers.map((header) => ({
        name: header.name.trim(),
        value: header.value || null,
      })),
      oauthClientId: nextClientId || null,
      oauthClientSecret: nextClientId ? clientSecret || (keepsSecret ? undefined : null) : null,
    }
    save.mutate(
      { existing: source && { sourceId: source.sourceId, configVersion }, connection },
      {
        onSuccess: onSaved,
        onError: (failure) => {
          /** The service may have moved since it was shown, so the admin confirms it again. */
          if (isApiClientError(failure) && failure.status === 409) setSignIn(null)
        },
      }
    )
  }

  const title = source ? 'Edit connection' : 'Add custom MCP server'
  return (
    <ChipModal
      open
      dismissDisabled={pending}
      onOpenChange={(open) => {
        if (!open) close()
      }}
      srTitle={title}
    >
      <ChipModalHeader onClose={close}>{title}</ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          value={name}
          maxLength={80}
          disabled={pending}
          onChange={(value) => {
            edited()
            setName(value)
          }}
        />
        <ChipModalField
          type='input'
          title='Server address'
          placeholder='https://'
          inputType='url'
          value={url}
          disabled={pending}
          onChange={(value) => {
            edited()
            setUrl(value)
          }}
        />
        <ChipModalField type='custom' title='Headers (optional)'>
          <div className='flex flex-col gap-2'>
            {headers.map((header) => (
              <div key={header.id} className='flex items-center gap-2'>
                <ChipInput
                  aria-label='Header name'
                  placeholder='Name'
                  value={header.name}
                  disabled={pending}
                  onChange={(event) =>
                    setHeader(header.id, { name: event.target.value, saved: false })
                  }
                />
                <SecretInput
                  aria-label={`Value of ${header.name || 'the header'}`}
                  placeholder={header.saved && keepsHeaders ? 'Saved' : 'Value'}
                  value={header.value}
                  disabled={pending}
                  onChange={(value) => setHeader(header.id, { value })}
                />
                <Chip
                  leftIcon={X}
                  aria-label={`Remove ${header.name || 'the header'}`}
                  disabled={pending}
                  onClick={() => {
                    edited()
                    setHeaders((rows) => rows.filter((row) => row.id !== header.id))
                  }}
                />
              </div>
            ))}
            {headers.length < MAX_HEADERS && (
              <div>
                <Chip
                  leftIcon={Plus}
                  disabled={pending}
                  onClick={() =>
                    setHeaders((rows) => [
                      ...rows,
                      { id: generateId(), name: '', value: '', saved: false },
                    ])
                  }
                >
                  Add header
                </Chip>
              </div>
            )}
          </div>
        </ChipModalField>
        {confirmed && (
          <ChipModalField type='custom' title='People sign in with OAuth at'>
            <div className='flex items-center justify-between gap-2 pl-2'>
              <p className='text-sm break-all text-[var(--text-body)]'>
                {confirmed.authorizationServer}
              </p>
              {source && (
                <Chip className='shrink-0' disabled={pending} onClick={findSignIn}>
                  {inspect.isPending ? 'Checking' : 'Check again'}
                </Chip>
              )}
            </div>
          </ChipModalField>
        )}
        {clientVisible && (
          <>
            <ChipModalField
              type='copy'
              title='Redirect URL'
              hint='Add this to the OAuth client.'
              value={confirmed.redirectUrl}
            />
            <ChipModalField
              type='input'
              title='OAuth client ID'
              required={confirmed.requiresClient}
              value={clientId}
              maxLength={512}
              autoComplete='off'
              disabled={pending}
              onChange={(value) => {
                edited()
                setClientId(value)
              }}
            />
            <ChipModalField
              type='input'
              inputType='password'
              title='OAuth client secret (optional)'
              placeholder={keepsSecret ? 'Saved' : undefined}
              value={clientSecret}
              autoComplete='off'
              disabled={pending}
              onChange={(value) => {
                edited()
                setClientSecret(value)
              }}
            />
          </>
        )}
        {confirmed && !clientVisible && (
          <div className='px-2'>
            <Chip disabled={pending} onClick={() => setShowClient(true)}>
              Use your own OAuth client
            </Chip>
          </div>
        )}
        <ChipModalError>
          {error?.message ??
            (secretWithoutClient
              ? 'Enter the client ID that goes with this secret.'
              : headerMissing
                ? 'Enter the header values again, because the server address changed.'
                : undefined)}
        </ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={close}
        primaryAction={
          confirmed
            ? {
                label: save.isPending ? 'Saving' : source ? 'Save' : 'Add source',
                disabled: pending || !complete,
                onClick: submit,
              }
            : {
                label: inspect.isPending ? 'Checking' : 'Continue',
                disabled: pending || !name.trim() || !url.trim(),
                onClick: findSignIn,
              }
        }
      />
    </ChipModal>
  )
}
