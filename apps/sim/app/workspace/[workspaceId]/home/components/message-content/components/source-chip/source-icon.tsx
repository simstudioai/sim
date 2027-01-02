'use client'

import { cn } from '@sim/emcn'
import { FileText } from '@sim/emcn/icons'
import { stripVersionSuffix } from '@sim/utils/string'
import { externalLinkHostname } from '@/components/chat/source-link'
import { Favicon } from '@/components/favicon'
import { GoogleDocsIcon, GoogleSheetsIcon, GoogleSlidesIcon } from '@/components/icons'
import { blockTypeToIconMap } from '@/lib/integrations/icon-mapping'
import type { SourceTagData } from '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags'
import { BrandIcon, type StyleableIcon } from '@/blocks/brand-icon'

/**
 * Brand marks by base block type. A connector id names the same product as its
 * integration block (`confluence`, `google_drive`), so the block's mark serves
 * the chip — through the catalog icon map rather than the connector registry,
 * which would drag seventy connector modules into every surface that renders
 * chat. Versioned catalog types (`gmail_v2`) collapse onto their base name.
 */
const BRAND_ICON_BY_BASE_TYPE: ReadonlyMap<string, StyleableIcon> = new Map(
  Object.entries(blockTypeToIconMap).map(([type, icon]) => [stripVersionSuffix(type), icon])
)

/** Docs, Sheets and Slides share a hostname; the first path segment identifies the product. */
const GOOGLE_DOCUMENT_ICON_BY_PATH: ReadonlyMap<string, StyleableIcon> = new Map([
  ['document', GoogleDocsIcon],
  ['spreadsheets', GoogleSheetsIcon],
  ['presentation', GoogleSlidesIcon],
])

const BRAND_TYPE_BY_HOSTNAME: ReadonlyMap<string, string> = new Map([
  ['github.com', 'github'],
  ['gitlab.com', 'gitlab'],
  ['notion.so', 'notion'],
  ['drive.google.com', 'google_drive'],
  ['mail.google.com', 'gmail'],
  ['calendar.google.com', 'google_calendar'],
])

interface SourceIconProps {
  source: SourceTagData
  size?: 'default' | 'inline'
  /**
   * Draws the generic document mark when the source has no brand mark or favicon. A plain link in
   * running text leaves it out: the glyph would only say "document" for any address.
   */
  withFallback?: boolean
}

/** Shared document mark, connector mark, favicon and fallback across all source presentations. */
export function SourceIcon({ source, size = 'default', withFallback = true }: SourceIconProps) {
  const hostname = externalLinkHostname(source.url)
  const ConnectorIcon = source.connectorType
    ? BRAND_ICON_BY_BASE_TYPE.get(stripVersionSuffix(source.connectorType))
    : undefined
  const DocumentIcon =
    hostname === 'docs.google.com'
      ? GOOGLE_DOCUMENT_ICON_BY_PATH.get(new URL(source.url).pathname.split('/')[1] ?? '')
      : undefined
  const hostBrandType =
    hostname === 'slack.com' || hostname?.endsWith('.slack.com')
      ? 'slack'
      : BRAND_TYPE_BY_HOSTNAME.get(hostname?.replace(/^www\./, '') ?? '')
  const HostIcon = hostBrandType ? BRAND_ICON_BY_BASE_TYPE.get(hostBrandType) : undefined
  const Icon = DocumentIcon ?? ConnectorIcon ?? HostIcon
  const className = cn('shrink-0', size === 'inline' ? 'size-3' : 'size-3.5')
  if (Icon) return <BrandIcon icon={Icon} className={className} />
  return (
    <Favicon
      host={hostname}
      className={className}
      fallback={
        withFallback ? (
          <FileText aria-hidden className={cn(className, 'text-[var(--text-icon)]')} />
        ) : null
      }
    />
  )
}
