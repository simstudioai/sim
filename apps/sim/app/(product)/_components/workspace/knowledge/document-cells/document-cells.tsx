'use client'

import { OverflowText } from '@sim/emcn/overflow-text'
import { StatusText } from '@sim/emcn/status'
import { Tooltip } from '@sim/emcn/tooltip'
import styles from '@/app/(product)/_components/workspace/knowledge/document-cells/document-cells.module.css'
import { formatTagValue } from '@/app/(product)/_components/workspace/knowledge/knowledge-base/model'
import { useViewerTimeZone } from '@/app/(product)/_components/workspace/workspace-session/workspace-session'
import {
  ALL_TAG_SLOTS,
  type DocumentData,
  getDocumentIndexingStatus,
  getFieldTypeForSlot,
  type TagDefinitionData,
} from '@/app/(product)/_lib/data/knowledge'
import {
  calendarDayFormatter,
  formatCalendarDate,
  formatTimestamp,
  LOCALE,
} from '@/app/(product)/_lib/shared/time'

/** Whether a document or chunk is searchable: two settled states, told apart by icon, not color. */
export function EnabledStatus({ enabled }: { enabled: boolean }) {
  return (
    <StatusText icon={enabled ? 'enable' : 'disable'} label={enabled ? 'Enabled' : 'Disabled'} />
  )
}

/** Where a document's indexing stands, and whether a finished one is searchable. */
export function DocumentStatus({
  document,
}: {
  document: Pick<
    DocumentData,
    'processingStatus' | 'processingOutcome' | 'processingError' | 'enabled'
  >
}) {
  switch (getDocumentIndexingStatus(document)) {
    case 'pending':
      return <StatusText icon='I046' label='Pending' />
    case 'processing':
      return <StatusText icon='I014' label='Processing' intent='info' />
    case 'skipped':
      return <StatusText icon='I134' label='Skipped' />
    case 'failed':
      return document.processingError ? (
        <span className={styles.status}>
          <Tooltip label={document.processingError}>
            <span className={styles.explained}>
              <StatusText icon='warning-circle' label='Failed' intent='danger' />
            </span>
          </Tooltip>
        </span>
      ) : (
        <StatusText icon='warning-circle' label='Failed' intent='danger' />
      )
    case 'completed':
      return <EnabledStatus enabled={document.enabled} />
    default:
      return <StatusText icon='I047' label='Unknown' />
  }
}

/** The upload day, with the full date and time on hover, in the viewer's zone once hydrated. */
export function UploadedDate({ instant }: { instant: string }) {
  const timeZone = useViewerTimeZone()
  const time = new Date(instant).getTime()
  if (Number.isNaN(time)) return null
  const day = formatCalendarDate(calendarDayFormatter(timeZone)(time))
  return (
    <Tooltip label={formatTimestamp(time, timeZone)}>
      <span className={styles.explained}>{day}</span>
    </Tooltip>
  )
}

interface TagValue {
  slot: string
  name: string
  value: string
}

/** A document's tag values, each read by its definition's type. */
function documentTagValues(
  document: DocumentData,
  definitions: ReadonlyMap<string, TagDefinitionData>
): TagValue[] {
  const values: TagValue[] = []
  for (const slot of ALL_TAG_SLOTS) {
    const raw = document[slot]
    if (raw === null || raw === undefined) continue
    const definition = definitions.get(slot)
    const type = definition?.fieldType || getFieldTypeForSlot(slot) || 'text'
    const value =
      type === 'number' && typeof raw === 'number'
        ? raw.toLocaleString(LOCALE)
        : formatTagValue(String(raw), type)
    if (value) values.push({ slot, name: definition?.displayName || slot, value })
  }
  return values
}

/** The values inline; when they clip, each `name: value` pair on hover. */
export function DocumentTags({
  document,
  definitions,
}: {
  document: DocumentData
  definitions: ReadonlyMap<string, TagDefinitionData>
}) {
  const tags = documentTagValues(document, definitions)
  if (tags.length === 0) return null
  const text = tags.map((tag) => tag.value).join(', ')
  return (
    <span className={styles.tags}>
      <OverflowText
        text={text}
        fullValue={tags.map((tag) => `${tag.name}: ${tag.value}`).join(' · ')}
      >
        {text}
      </OverflowText>
    </span>
  )
}
