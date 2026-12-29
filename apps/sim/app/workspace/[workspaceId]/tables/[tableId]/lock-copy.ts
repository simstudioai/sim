/**
 * Single source of truth for lock vocabulary shared by the Table Security modal
 * and the lock toasts (the on-open announcement and blocked actions). Kept out of
 * `lib/table/mutation-locks.ts` — that module is server-tainted (importing it
 * from a client component pulls `next/headers` into the browser bundle).
 *
 * The modal speaks Allow/Deny, so this copy does too: a set lock reads as its
 * action being "disabled", never as a separate "locked" state.
 */

import { TABLE_LOCK_FLAGS, type TableLockKind, type TableLocks } from '@/lib/table/types'

export interface LockField {
  /** The `TableLocks` flag this row controls. */
  key: keyof TableLocks
  kind: TableLockKind
  /** The action being denied, phrased to read inside a list. */
  noun: string
  label: string
  hint: string
}

export const LOCK_FIELDS: LockField[] = [
  {
    key: 'insertLocked',
    kind: 'insert',
    noun: 'inserting rows',
    label: 'Inserting rows',
    hint: 'Deny blocks all new rows, including from CSV imports, the API, workflows, and Sim',
  },
  {
    key: 'updateLocked',
    kind: 'update',
    noun: 'updating rows',
    label: 'Updating rows',
    hint: 'Deny blocks all edits to existing cells. Workflow and enrichment columns still fill in',
  },
  {
    key: 'deleteLocked',
    kind: 'delete',
    noun: 'deleting rows',
    label: 'Deleting rows',
    hint: 'Deny blocks deleting rows, deleting the table, and removing or retyping columns',
  },
  {
    key: 'schemaLocked',
    kind: 'schema',
    noun: 'changing the table schema',
    label: 'Changing table schema',
    hint: 'Deny blocks adding, renaming, retyping, or removing columns. Removing or retyping also needs Deleting rows set to Allow',
  },
]

/**
 * Tooltip for a control a denied action disables. One sentence per lock kind so
 * the grid chrome (New row, New column, the column menu, the expanded editor's
 * Save) all name the same Table Security row.
 */
export const LOCK_TOOLTIPS: Record<TableLockKind, string> = {
  insert: 'Inserting rows is disabled in Table security',
  update: 'Updating rows is disabled in Table security',
  delete: 'Deleting rows is disabled in Table security',
  schema: 'Changing the table schema is disabled in Table security',
}

/** Why the table's own lock denies an action; nothing when it is allowed. */
export function blockedReason(
  kind: TableLockKind,
  locks: TableLocks | null | undefined
): string | undefined {
  return locks?.[TABLE_LOCK_FLAGS[kind]] ? LOCK_TOOLTIPS[kind] : undefined
}

/** The denied actions' nouns, in display order. Empty when everything is allowed. */
export function lockedNouns(locks: TableLocks): string[] {
  return LOCK_FIELDS.filter((f) => locks[f.key]).map((f) => f.noun)
}

/**
 * Why a locked-table notice was raised. `'status'` is the informational case
 * (the announcement shown once when a restricted table is opened); the rest are
 * actions the user just tried and couldn't do.
 */
export type BlockedTableAction =
  'add-row' | 'add-column' | 'delete-column' | 'delete-table' | 'edit-cell' | 'status'

/**
 * Copy for the action the user attempted, in the modal's vocabulary: each
 * notice names the Table Security row that denies it, so the reader knows which
 * setting an admin has to flip.
 */
export function describeBlockedAction(
  action: BlockedTableAction,
  locks: TableLocks
): { title: string; text: string } {
  switch (action) {
    case 'add-row':
      return {
        title: 'Inserting rows is disabled',
        text: 'An admin has set Inserting rows to Deny in Table security',
      }
    case 'add-column':
      return {
        title: 'Changing the table schema is disabled',
        text: 'An admin has set Changing table schema to Deny in Table security',
      }
    case 'delete-column':
      // Reachable with Changing Table Schema on Allow but Deleting rows on Deny —
      // removing a column clears its value from every row, so it needs both.
      return locks.schemaLocked
        ? {
            title: 'Changing the table schema is disabled',
            text: 'An admin has set Changing table schema to Deny in Table security',
          }
        : {
            title: 'Deleting rows is disabled',
            text: 'Removing a column clears its value from every row, so Deleting rows must be set to Allow in Table security',
          }
    case 'delete-table':
      return {
        title: 'Deleting rows is disabled',
        text: 'Deleting the table removes every row, so Deleting rows must be set to Allow in Table security',
      }
    case 'edit-cell':
      return {
        title: 'Updating rows is disabled',
        text: 'An admin has set Updating rows to Deny in Table security',
      }
    case 'status': {
      const nouns = lockedNouns(locks)
      return {
        title: 'Table security',
        text: `An admin has set ${nouns.join(', ')} to Deny on this table`,
      }
    }
  }
}
