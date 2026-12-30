'use client'

import { useMemo } from 'react'
import { createParser, parseAsBoolean, useQueryStates } from 'nuqs'
import { backWithoutPromptIf } from '@/components/settings/use-settings-browser-navigation'

/** No record id is longer than this; a longer value reads as no open record. */
const MAX_RECORD_ID_LENGTH = 128

const recordIdParser = createParser({
  parse: (value) => (value.length > 0 && value.length <= MAX_RECORD_ID_LENGTH ? value : null),
  serialize: String,
})

const subviewParsers = { id: recordIdParser, creating: parseAsBoolean.withDefault(false) }

/** A settings section's record sub-view: one record's detail, which is also where it is edited. */
interface SettingsRecordSubview {
  /** The open record's id. Resolve it against the loaded list: a dead or stale id shows the list. */
  id: string | null
  /** Opens a record's detail as a new history entry. */
  open: (recordId: string) => void
  /**
   * Returns to the list: back, when the entry behind is this page with no sub-view open (it was
   * opened from there), or by replacing the entry, for a deep link or a refresh. Pass
   * `{ history: 'replace' }` when the close is part of a move to another view in the same update,
   * or is followed by another URL write: going back is asynchronous, so a write right after it
   * lands on the entry being left and is lost. It never asks about unsaved changes, so guard it
   * first. Does nothing while no sub-view is open.
   */
  close: (options?: { history: 'replace' }) => void
}

/** A section's record sub-view and its create flow. */
interface SettingsCreateSubview extends SettingsRecordSubview {
  creating: boolean
  /** Opens the create flow as a new history entry. */
  create: () => void
  /** After a create, the form gives way to the record it made, without a second history entry. */
  showCreated: (recordId: string) => void
}

interface SubviewKeys {
  /** The URL key of the open record's id, such as `mcpServerId`. Keep a page's existing key. */
  idParam: string
}

interface CreateSubviewKeys extends SubviewKeys {
  /** The URL key of the create flow, such as `createProvider`. */
  createParam: string
}

/**
 * The open sub-view of a settings section, held in the URL, so the header's Back (and the
 * browser's) closes it and a refresh or a shared link reopens it. The one way a settings list
 * opens a record's detail.
 *
 * Opening pushes a history entry, and closing goes back through it to the list (or replaces a
 * deep-linked one); showing what a create made replaces the form's entry. So the list is never in
 * history twice, and Back from it leaves the page instead of reopening the record. Open the detail
 * only when `id` names a loaded record; while the list's first read is pending and `id` or
 * `creating` is set, render nothing rather than the list, so a deep link never flashes it.
 */
export function useSettingsSubview(keys: SubviewKeys): SettingsRecordSubview
export function useSettingsSubview(keys: CreateSubviewKeys): SettingsCreateSubview
export function useSettingsSubview({
  idParam,
  createParam,
}: SubviewKeys & { createParam?: string }): SettingsRecordSubview | SettingsCreateSubview {
  const createKey = createParam ?? `${idParam}Create`
  const [{ id, creating }, setSubview] = useQueryStates(subviewParsers, {
    history: 'push',
    clearOnDefault: true,
    urlKeys: { id: idParam, creating: createKey },
  })
  // Stable while the URL holds the same sub-view, so callers can list it as a dependency.
  return useMemo(() => {
    const record: SettingsRecordSubview = {
      id,
      open: (recordId) => void setSubview({ id: recordId, creating: null }),
      close: (options) => {
        if (id === null && !creating) return
        const isList = (previous: URL) =>
          previous.pathname === window.location.pathname &&
          !previous.searchParams.has(idParam) &&
          !previous.searchParams.has(createKey)
        if (!options && backWithoutPromptIf(isList)) return
        void setSubview({ id: null, creating: null }, { history: 'replace' })
      },
    }
    if (!createParam) return record
    return {
      ...record,
      creating,
      create: () => void setSubview({ id: null, creating: true }),
      showCreated: (recordId: string) =>
        void setSubview({ id: recordId, creating: null }, { history: 'replace' }),
    }
  }, [id, creating, idParam, createKey, createParam, setSubview])
}
