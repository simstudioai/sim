'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react'
import { generateId } from '@sim/utils/id'
import { type CommandId, createLogger, isMacPlatform } from '@/app/(product)/_lib/data/workflows'

const logger = createLogger('GlobalCommands')

interface ParsedShortcut {
  key: string
  mod?: boolean
  ctrl?: boolean
  meta?: boolean
  shift?: boolean
  alt?: boolean
}

interface GlobalCommand {
  id?: string
  /** Keyboard binding. Omit for palette-only commands invoked by id. */
  shortcut?: string
  allowInEditable?: boolean
  handler: (event: KeyboardEvent) => void
}

interface RegistryCommand extends GlobalCommand {
  id: string
  parsed: ParsedShortcut | null
}

interface GlobalCommandsContextValue {
  register: (commands: GlobalCommand[]) => () => void
  invoke: (id: string) => boolean
}

const GlobalCommandsContext = createContext<GlobalCommandsContextValue | null>(null)

function parseShortcut(shortcut: string): ParsedShortcut {
  const parts = shortcut.split('+').map((p) => p.trim())
  const modifiers = new Set(parts.slice(0, -1).map((p) => p.toLowerCase()))
  const last = parts[parts.length - 1]

  return {
    key: last.length === 1 ? last.toLowerCase() : last,
    mod: modifiers.has('mod'),
    ctrl: modifiers.has('ctrl'),
    meta: modifiers.has('meta') || modifiers.has('cmd') || modifiers.has('command'),
    shift: modifiers.has('shift'),
    alt: modifiers.has('alt') || modifiers.has('option'),
  }
}

/**
 * Maps a KeyboardEvent.code value to the logical key name used in shortcut definitions.
 * Needed for international keyboard layouts where e.key may produce unexpected characters
 * (e.g. macOS Option+letter yields 'å' instead of 'a', dead keys yield 'Dead').
 */
function codeToKey(code: string): string | undefined {
  if (code.startsWith('Key')) return code.slice(3).toLowerCase()
  if (code.startsWith('Digit')) return code.slice(5)
  return undefined
}

function matchesShortcut(e: KeyboardEvent, parsed: ParsedShortcut): boolean {
  const isMac = isMacPlatform()
  const expectedCtrl = parsed.ctrl || (parsed.mod ? !isMac : false)
  const expectedMeta = parsed.meta || (parsed.mod ? isMac : false)
  const eventKey = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const keyMatches = eventKey === parsed.key || codeToKey(e.code) === parsed.key

  return (
    keyMatches &&
    !!e.ctrlKey === !!expectedCtrl &&
    !!e.metaKey === !!expectedMeta &&
    !!e.shiftKey === !!parsed.shift &&
    !!e.altKey === !!parsed.alt
  )
}

/** Platform-resolved signature of a shortcut, so `Mod+K`, `Cmd+K`, and `Meta+K` compare equal on mac. */
function shortcutSignature(parsed: ParsedShortcut, isMac: boolean): string {
  const ctrl = parsed.ctrl || (parsed.mod ? !isMac : false)
  const meta = parsed.meta || (parsed.mod ? isMac : false)
  return `${parsed.key}|${+ctrl}|${+meta}|${+!!parsed.shift}|${+!!parsed.alt}`
}

/**
 * Whether `element` is an editable region for the purposes of the editable guard.
 * `isContentEditable` is the browser's computed editability, so focusable descendants of a
 * `contenteditable` root count as editable, while `contenteditable="false"` (e.g. a rich-text
 * editor in read-only mode) does not — commands with `allowInEditable: false` still fire there.
 */
function isEditableElement(element: Element | null): boolean {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return true
  return element instanceof HTMLElement && element.isContentEditable
}

/**
 * Whether the focused element (or an ancestor) declares it owns `parsed` via a comma-separated
 * `data-owned-shortcuts` attribute (e.g. a rich-text editor that binds `Mod+K` to links). Such a
 * shortcut is left for that element to handle instead of firing the global command.
 */
function focusedElementOwnsShortcut(parsed: ParsedShortcut, isMac: boolean): boolean {
  const active = document.activeElement
  const owner = active instanceof HTMLElement ? active.closest('[data-owned-shortcuts]') : null
  if (!owner) return false
  const target = shortcutSignature(parsed, isMac)
  return (owner.getAttribute('data-owned-shortcuts') ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .some((entry) => shortcutSignature(parseShortcut(entry), isMac) === target)
}

/**
 * The legacy workspace's keyboard command registry, for the Workflows tab: one capture-phase
 * `keydown` listener that runs the first registered command whose shortcut matches, honouring each
 * command's editable guard and any focused element that owns the shortcut. Commands come from
 * `createCommand` (the seam's `COMMAND_DEFINITIONS`), so shortcuts stay defined in one place.
 */
export function GlobalCommandsProvider({ children }: { children: ReactNode }) {
  const registryRef = useRef<Map<string, RegistryCommand> | null>(null)
  const registry = (registryRef.current ??= new Map())
  const isMac = useMemo(() => isMacPlatform(), [])

  const register = useCallback((commands: GlobalCommand[]) => {
    const createdIds: string[] = []
    for (const cmd of commands) {
      const id = cmd.id ?? generateId()
      const parsed = cmd.shortcut ? parseShortcut(cmd.shortcut) : null
      registry.set(id, {
        ...cmd,
        id,
        parsed,
        allowInEditable: cmd.allowInEditable ?? true,
      })
      createdIds.push(id)
    }

    return () => {
      for (const id of createdIds) {
        registry.delete(id)
      }
    }
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return

      for (const [, cmd] of registry) {
        if (!cmd.parsed) continue
        if (!cmd.allowInEditable && isEditableElement(document.activeElement)) continue

        if (matchesShortcut(e, cmd.parsed)) {
          if (focusedElementOwnsShortcut(cmd.parsed, isMac)) continue
          e.preventDefault()
          e.stopPropagation()
          try {
            cmd.handler(e)
          } catch (err) {
            logger.error('Global command handler threw', { id: cmd.id, err })
          }
          return
        }
      }
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [isMac])

  const invoke = useCallback((id: string): boolean => {
    const cmd = registry.get(id)
    if (!cmd) return false
    try {
      cmd.handler(new KeyboardEvent('keydown'))
    } catch (err) {
      logger.error('Global command handler threw', { id, err })
    }
    return true
  }, [])

  const value = useMemo<GlobalCommandsContextValue>(
    () => ({ register, invoke }),
    [register, invoke]
  )

  return <GlobalCommandsContext.Provider value={value}>{children}</GlobalCommandsContext.Provider>
}

/**
 * Registers keyboard commands for the lifetime of the calling component. The registered handlers
 * read the latest list each time they run, so callers need not memoize their handlers.
 */
export function useRegisterGlobalCommands(commands: GlobalCommand[] | (() => GlobalCommand[])) {
  const ctx = useContext(GlobalCommandsContext)
  if (!ctx) {
    throw new Error('useRegisterGlobalCommands must be used within GlobalCommandsProvider')
  }

  const commandsRef = useRef<GlobalCommand[]>([])
  const list = typeof commands === 'function' ? commands() : commands
  commandsRef.current = list

  useEffect(() => {
    const wrappedCommands = commandsRef.current.map((cmd) => ({
      ...cmd,
      handler: (event: KeyboardEvent) => {
        const currentCmd = commandsRef.current.find((c) => c.id === cmd.id)
        if (currentCmd) {
          currentCmd.handler(event)
        }
      },
    }))
    const unregister = ctx.register(wrappedCommands)
    return unregister
  }, [])
}

/**
 * Runs a registered command by id, as its shortcut would, so a menu item or button reaches the
 * same behaviour without duplicating it. Returns false when nothing has registered that id.
 */
export function useInvokeGlobalCommand(): (id: CommandId) => boolean {
  const ctx = useContext(GlobalCommandsContext)
  if (!ctx) {
    throw new Error('useInvokeGlobalCommand must be used within GlobalCommandsProvider')
  }
  return ctx.invoke
}
