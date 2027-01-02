'use client'

import { createContext, type ReactNode, useContext } from 'react'
import { textLinkClass } from '@sim/emcn'
import { SourceIcon } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip/source-icon'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { SourcePreview } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-preview'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

/** Retrieved metadata takes precedence over generic public-page metadata. */
export const LinkSourcesContext = createContext<ReadonlyMap<string, SourceTagData>>(new Map())

interface ExternalLinkProps {
  href: string
  children?: ReactNode
}

/**
 * The anchor stays inline so long link text wraps with the surrounding prose. It leads with the
 * site's mark only when there is a real one (a brand mark or a loaded favicon).
 */
export function ExternalLink({ href, children }: ExternalLinkProps) {
  const source = useContext(LinkSourcesContext).get(href) ?? { url: href }
  const navigate = useSourceNavigation(source)
  return (
    <SourcePreview key={source.url} source={source}>
      <a
        href={href}
        className={textLinkClass}
        target='_blank'
        rel='noopener noreferrer'
        onClick={navigate}
        onAuxClick={navigate}
      >
        <span
          aria-hidden
          className='mr-1 inline-flex items-center align-middle empty:hidden has-[>.hidden:only-child]:hidden'
        >
          <SourceIcon source={source} withFallback={false} />
        </span>
        {children}
      </a>
    </SourcePreview>
  )
}
