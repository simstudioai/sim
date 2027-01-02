'use client'

import { useState } from 'react'
import { Chip, ChipLink, Code, FieldError, useCopyToClipboard } from '@sim/emcn'
import { Check, Duplicate } from '@sim/emcn/icons'

interface SlackAppManifestProps {
  manifest: string
  createAppUrl?: string
  disabled?: boolean
}

const MANIFEST_NOT_READY_REASON = "Manifest isn't ready"

/** Opens new app creation or provides the manifest for updating an existing app. */
export function SlackAppManifest({ manifest, createAppUrl, disabled }: SlackAppManifestProps) {
  if (createAppUrl) {
    return disabled || !manifest ? (
      <Chip variant='primary' disabled disabledReason={MANIFEST_NOT_READY_REASON}>
        Create Slack app
      </Chip>
    ) : (
      <ChipLink variant='primary' href={createAppUrl} target='_blank' rel='noopener noreferrer'>
        Create Slack app
      </ChipLink>
    )
  }

  return <SlackManifestUpdate manifest={manifest} disabled={disabled} />
}

function SlackManifestUpdate({ manifest, disabled }: Omit<SlackAppManifestProps, 'createAppUrl'>) {
  const { copied, copy } = useCopyToClipboard()
  const [copiedManifest, setCopiedManifest] = useState<string | null>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const showCopied = copied && copiedManifest === manifest && !copyFailed

  async function copyManifest() {
    setCopyFailed(false)
    const success = await copy(manifest)
    if (!success) {
      setCopyFailed(true)
      return
    }
    setCopiedManifest(manifest)
  }

  return (
    <div className='space-y-2'>
      <div className='flex flex-wrap items-center gap-2'>
        <Chip
          variant='primary'
          leftIcon={showCopied ? Check : Duplicate}
          disabled={disabled || !manifest}
          disabledReason={MANIFEST_NOT_READY_REASON}
          onClick={() => void copyManifest()}
        >
          {showCopied ? 'Copied' : 'Copy manifest'}
        </Chip>
        {showCopied && (
          <span role='status' className='sr-only'>
            Manifest copied
          </span>
        )}
      </div>
      {copyFailed && (
        <FieldError>Couldn't copy manifest. Allow clipboard access and try again</FieldError>
      )}
      <details>
        <summary className='cursor-pointer text-caption text-[var(--text-muted)]'>
          View manifest
        </summary>
        <div className='mt-2 overflow-hidden rounded-md border border-[var(--border)]'>
          <Code.Viewer code={manifest} language='json' wrapText className='max-h-45' />
        </div>
      </details>
    </div>
  )
}
