'use client'

import { useEffect, useState } from 'react'
import { organizationRoutes } from '@/lib/navigation/paths'
import { consumeLinkDraft } from '@/app/extension/create-link/destination'
import { ExtensionNotice } from '@/app/extension/notice'
import { SimLinkModal } from '@/app/o/[organizationId]/links/sim-link-modal'

interface LinkDraftProps {
  organizationId: string
}

export function LinkDraft({ organizationId }: LinkDraftProps) {
  const [url, setUrl] = useState<string>()
  const [closed, setClosed] = useState(false)
  useEffect(() => {
    const initial = consumeLinkDraft()
    setUrl((current) => current ?? initial)
  }, [])
  if (closed) return <ExtensionNotice title='Draft closed' />
  if (url === undefined) return null
  return (
    <SimLinkModal
      organizationId={organizationId}
      initialUrl={url}
      onClose={() => {
        setClosed(true)
        window.close()
      }}
      onSaved={() => window.location.replace(organizationRoutes(organizationId).simLinks)}
    />
  )
}
