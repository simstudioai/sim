'use client'

import { type Dispatch, type SetStateAction, useEffect } from 'react'
import { FILE_DOC_SEED } from '@sim/realtime-protocol/file-doc'
import type { Editor } from '@tiptap/react'
import {
  type CollaborationStatus,
  isCollabReady,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/readiness'
import type { FileDocCollaboration } from '@/app/workspace/[workspaceId]/files/components/file-viewer/rich-markdown-editor/collaboration/use-file-doc-collaboration'

interface CollaborationLifecycleOptions {
  collaboration: FileDocCollaboration | null
  editor: Editor | null
  setStatus: Dispatch<SetStateAction<CollaborationStatus>>
  canEdit: boolean
  /** For a host that also saves the document itself when it is not shared. */
  onClientAutosaveChange?: (canAutosave: boolean) => void
  onReadOnlyJoinRejected?: () => void
}

/**
 * The collaborative document lifecycle. In one effect because the three concerns
 * are one state machine keyed off the same provider events:
 * - **observe** readiness: the server seeds the doc authoritatively (content +
 *   `initialContentLoaded` flag in ONE Yjs update), so the client only watches for
 *   synced AND seeded — it never imports content itself on the happy path;
 * - **gate** the parent's autosave until the doc is synced AND seeded, so an
 *   empty/still-syncing doc can never overwrite the real file's markdown mirror;
 * - **preview** stored content in a separate read-only editor until authoritative content arrives.
 *   A retryable timeout never seeds the shared Y.Doc, so late server content cannot duplicate it.
 *   Terminal failures keep any existing live content visible but never editable.
 *
 * `ready` (synced+seeded) gates BOTH the editor's editability (a user must never
 * type into an empty/unsynced doc) and the parent's autosave. Non-collaborative
 * documents are never gated. The server seeds the doc authoritatively (content + the
 * seed flag arrive together), so the client only observes readiness. `provider.joinError`
 * is latched, so a fatal rejection that fired before this subscription is not missed.
 */
export function useCollaborationLifecycle({
  collaboration,
  editor,
  setStatus,
  canEdit,
  onClientAutosaveChange,
  onReadOnlyJoinRejected,
}: CollaborationLifecycleOptions): void {
  useEffect(() => {
    /**
     * Readiness is a protocol fact, never a timing guess: the relay attaches a client only once its
     * room holds the whole document (it awaits the shared-stream catch-up and the server seed before
     * answering a join), so a completed sync IS the finished document and revealing on it cannot show
     * an intermediate state. This deliberately does NOT wait for the document to "stop moving" — a
     * quiet-frame gate was tried and it is unsound in both directions: it delays the reveal of a
     * document that was already correct, and it opens mid-flight anyway whenever the updates arrive
     * more than a frame apart (which is what a remote Redis and a long room history produce).
     */
    const setReady = (ready: boolean, fatal = false, retrying = false) => {
      // Child-local: gates editability (a user must never type into an unsynced/unseeded doc).
      setStatus((previous) => {
        if (fatal) return 'fatal'
        if (ready) return 'ready'
        if (retrying) return 'reconnecting'
        return previous === 'ready' || previous === 'reconnecting' ? 'reconnecting' : 'connecting'
      })
      // Parent: gates CLIENT autosave. In a collaborative session the relay persists the doc to
      // markdown server-side (debounced + on last-disconnect), so the client must NOT also autosave —
      // a stale keystroke saving over a server/copilot edit is the clobber the server path closes.
      // Only the non-collaborative (solo) path client-autosaves.
      onClientAutosaveChange?.(collaboration ? false : ready)
    }
    if (!collaboration) {
      setReady(true)
      return
    }
    const { provider, doc } = collaboration
    if (!editor) {
      setReady(false)
      return
    }
    const config = doc.getMap(FILE_DOC_SEED.configMap)

    if (!provider) {
      setReady(false)
      return
    }

    const report = () => {
      const synced = provider.synced
      const seeded = config.get(FILE_DOC_SEED.flag) === true
      const fatal = provider.joinError?.retryable === false
      if (fatal && !canEdit && provider.joinError?.code === 'ACCESS_DENIED') {
        onReadOnlyJoinRejected?.()
      }
      setReady(
        isCollabReady({ synced, seeded, fatal }),
        fatal,
        provider.joinError?.retryable === true
      )
    }
    /** Rejections must close the editing gate even if the document was already seeded. */
    const onJoinError = () => report()

    provider.on('synced', report)
    provider.on('join-error', onJoinError)
    config.observe(report)
    report()

    return () => {
      provider.off('synced', report)
      provider.off('join-error', onJoinError)
      config.unobserve(report)
      // Report NOT ready on teardown — the safe direction. If this effect ever re-runs while mounted
      // (a future dep change), briefly gating autosave off is harmless; reporting `true` here could
      // ungate it while the doc is unready.
      onClientAutosaveChange?.(false)
    }
  }, [collaboration, editor, setStatus, onClientAutosaveChange, canEdit, onReadOnlyJoinRejected])
}

/**
 * Owns editability for the collaborative lifecycle: `useEditor`'s `editable` is only the initial
 * value, and the streaming/settle effect only moves content in collab mode (never toggles
 * editability) — so re-apply here whenever collaboration readiness (synced + seeded) or an agent
 * stream flips `isEditable`.
 */
export function useCollaborativeEditable(
  editor: Editor | null,
  enabled: boolean,
  isEditable: boolean
): void {
  useEffect(() => {
    if (!editor || !enabled) return
    if (editor.isEditable === isEditable) return
    // Defer out of the render/commit phase. `isEditable` flips from collab readiness (synced + seeded),
    // which is driven by a Yjs `config.observe` firing synchronously inside `Y.applyUpdate` — so this
    // effect can run while React is mid-render. `setEditable` re-applies the view state and emits an
    // `update` that the React binding commits with `flushSync`, which throws ("cannot flush while
    // rendering") in that window. A microtask runs right after the current commit, before paint; re-check
    // liveness/value since either can change before it fires.
    let cancelled = false
    queueMicrotask(() => {
      if (cancelled || editor.isDestroyed) return
      if (editor.isEditable !== isEditable) editor.setEditable(isEditable)
    })
    return () => {
      cancelled = true
    }
  }, [editor, enabled, isEditable])
}
