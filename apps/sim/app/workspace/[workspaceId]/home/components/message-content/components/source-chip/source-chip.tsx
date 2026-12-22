'use client'

import { cn, OverflowText } from '@sim/emcn'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'
import { SourceIcon } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-chip/source-icon'
import { useSourceNavigation } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { linkSiteName } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-link'
import { SourcePreview } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-preview'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'

/** The source's site or provider, separate from its document title. */
export function sourceSiteName(source: SourceTagData): string {
  return linkSiteName(source.url, source.siteName)
}

/** Citations identify the document; source metadata is the fallback when its title is unavailable. */
export function sourceLabel(source: SourceTagData): string {
  return source.title?.trim() || sourceSiteName(source)
}

interface SourceChipProps {
  source: SourceTagData
}

/**
 * A cited document as a small subtle tag — the connector's brand mark or the
 * site favicon, then the document title — used inline at the citation point and
 * again in the footer strip. 20px tall so it sits inside a line of prose; the
 * 30px `Chip` is the wrong scale for a citation. Opens the document like any external link in the reply.
 */
export function SourceChip({ source }: SourceChipProps) {
  const navigate = useSourceNavigation(source)
  /** Slack's connector prefixes channel titles with `#channel: `; direct messages omit `#`. */
  const slackChannel =
    source.connectorType === 'slack' ? source.title?.match(/^(#[^:\s]+): /)?.[1] : undefined

  return (
    <SourcePreview key={source.url} source={source}>
      <a
        href={source.url}
        target='_blank'
        rel='noopener noreferrer'
        onClick={navigate}
        onAuxClick={navigate}
        className={cn(
          'inline-flex h-[20px] max-w-[160px] shrink-0 items-center gap-1 rounded-[6px] bg-[var(--surface-5)] px-1.5 align-middle text-caption leading-[18px] font-normal no-underline transition-colors dark:bg-[var(--surface-4)] hover-hover:bg-[var(--surface-hover)] hover-hover:text-[var(--text-primary)]',
          QUIET_TEXT_CLASS
        )}
      >
        <SourceIcon source={source} size='inline' />
        <OverflowText label={slackChannel ?? sourceLabel(source)} tooltipEnabled={false} />
      </a>
    </SourcePreview>
  )
}
