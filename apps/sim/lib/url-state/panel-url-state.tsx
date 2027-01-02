'use client'

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from 'react'
import {
  type Options,
  type SetValues,
  useQueryStates,
  type UseQueryStatesKeysMap,
  type UseQueryStatesOptions,
  type UseQueryStatesReturn,
  type Values,
} from 'nuqs'

/** One panel location's query string, held in memory instead of the window URL. */
export interface PanelUrlStore {
  getSnapshot: () => string
  subscribe: (onChange: () => void) => () => void
  write: (search: URLSearchParams) => void
}

/** Renders a query string the way the URL shows it: `?a=1`, or empty. */
function renderQuery(search: URLSearchParams): string {
  const query = search.toString()
  return query ? `?${query}` : ''
}

/** Creates the in-memory query of one panel location, seeded with its starting query. */
export function createPanelUrlStore(initialQuery = ''): PanelUrlStore {
  let query = renderQuery(new URLSearchParams(initialQuery))
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => query,
    subscribe: (onChange) => {
      listeners.add(onChange)
      return () => listeners.delete(onChange)
    },
    write: (search) => {
      const next = renderQuery(search)
      if (next === query) return
      query = next
      for (const listener of listeners) listener()
    },
  }
}

const PanelUrlStoreContext = createContext<PanelUrlStore | null>(null)

interface PanelUrlStateProviderProps {
  store: PanelUrlStore
  children: ReactNode
}

/**
 * Points the scoped query hooks below it at a panel location's in-memory query instead of the
 * window URL, so a resource in the chat panel keeps its search, page and tab to itself.
 *
 * Not a nested nuqs adapter: nuqs keeps its sync emitter, throttle queue and debounce controller
 * in module-global singletons keyed only by the URL key, so a write under one adapter would reach
 * every hook with that key and the Home URL. The scoped hooks never enter that queue.
 */
export function PanelUrlStateProvider({ store, children }: PanelUrlStateProviderProps) {
  return <PanelUrlStoreContext.Provider value={store}>{children}</PanelUrlStoreContext.Provider>
}

type KeyMapParser = UseQueryStatesKeysMap[string]
type QueryValue = string | string[] | null

function readValue(parser: KeyMapParser, search: URLSearchParams, key: string): unknown {
  const query: QueryValue = parser.type === 'multi' ? search.getAll(key) : search.get(key)
  const absent = query === null || (Array.isArray(query) && query.length === 0)
  return (absent ? null : safeParse(parser, query)) ?? parser.defaultValue ?? null
}

/** A malformed value reads as absent, as nuqs's own safe parse does. */
function safeParse(parser: KeyMapParser, query: QueryValue): unknown {
  try {
    return (parser.parse as (value: QueryValue) => unknown)(query)
  } catch {
    return null
  }
}

function readValues<KeyMap extends UseQueryStatesKeysMap>(
  keyMap: KeyMap,
  search: URLSearchParams,
  urlKeys: Partial<Record<keyof KeyMap, string>> | null
): Values<KeyMap> {
  return Object.fromEntries(
    Object.entries(keyMap).map(([key, parser]) => [
      key,
      readValue(parser, search, urlKeys?.[key] ?? key),
    ])
  ) as Values<KeyMap>
}

const noopSubscribe = () => () => {}
const emptySnapshot = () => ''

/**
 * nuqs's `useQueryStates`, scoped to the chat panel: under a {@link PanelUrlStateProvider} it
 * reads and writes that location's in-memory query, elsewhere it is nuqs's hook unchanged. It
 * reuses the parsers' parse, serialize, equality, default and clear-on-default; history, shallow,
 * scroll and rate-limit options only mean something for the window URL and are ignored in memory.
 * Pass a module-level key map: its identity keys the parsed values.
 */
export function useScopedQueryStates<KeyMap extends UseQueryStatesKeysMap>(
  keyMap: KeyMap,
  options: Partial<UseQueryStatesOptions<KeyMap>> = {}
): UseQueryStatesReturn<KeyMap> {
  const store = useContext(PanelUrlStoreContext)
  const urlResult = useQueryStates(keyMap, options)
  const query = useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? emptySnapshot,
    store?.getSnapshot ?? emptySnapshot
  )
  const clearOnDefault = options.clearOnDefault
  // Callers often rebuild `urlKeys` inline, so it is keyed by its contents rather than identity.
  const urlKeysSignature = JSON.stringify(options.urlKeys ?? null)
  const stableUrlKeys = useMemo(
    () => JSON.parse(urlKeysSignature) as Partial<Record<keyof KeyMap, string>> | null,
    [urlKeysSignature]
  )
  const values = useMemo(
    () => readValues(keyMap, new URLSearchParams(query), stableUrlKeys),
    [query, keyMap, stableUrlKeys]
  )
  const setValues = useCallback<SetValues<KeyMap>>(
    (update, callOptions: Options = {}) => {
      if (!store) return Promise.resolve(new URLSearchParams())
      const search = new URLSearchParams(store.getSnapshot())
      const next =
        (typeof update === 'function'
          ? update(readValues(keyMap, search, stableUrlKeys))
          : update) ?? Object.fromEntries(Object.keys(keyMap).map((key) => [key, null]))
      for (const [key, value] of Object.entries(next)) {
        const parser = keyMap[key]
        if (!parser || value === undefined) continue
        const urlKey = stableUrlKeys?.[key] ?? key
        const clear =
          (callOptions.clearOnDefault ?? parser.clearOnDefault ?? clearOnDefault ?? true) &&
          parser.defaultValue !== undefined &&
          (parser.eq ?? Object.is)(value, parser.defaultValue)
        search.delete(urlKey)
        if (value === null || clear) continue
        const serialized = (parser.serialize ?? String)(value) as string | string[]
        for (const item of [serialized].flat()) search.append(urlKey, item)
      }
      store.write(search)
      return Promise.resolve(search)
    },
    [store, keyMap, stableUrlKeys, clearOnDefault]
  )
  const scoped = useMemo<UseQueryStatesReturn<KeyMap>>(
    () => [values, setValues],
    [values, setValues]
  )
  return store ? scoped : urlResult
}

type ScopedValue<Parser extends KeyMapParser> = Values<{ value: Parser }>['value']
type ScopedUpdate<Parser extends KeyMapParser> =
  ScopedValue<Parser> | null | ((old: ScopedValue<Parser>) => ScopedValue<Parser> | null)

/**
 * nuqs's `useQueryState(key, parser)`, scoped to the chat panel like
 * {@link useScopedQueryStates}. Pass a module-level parser.
 */
export function useScopedQueryState<Parser extends KeyMapParser>(
  key: string,
  parser: Parser
): [
  ScopedValue<Parser>,
  (value: ScopedUpdate<Parser>, options?: Options) => Promise<URLSearchParams>,
] {
  const keyMap = useMemo(() => ({ value: parser }), [parser])
  const urlKeys = useMemo(() => ({ value: key }), [key])
  const [values, setValues] = useScopedQueryStates(keyMap, { urlKeys })
  const setValue = useCallback(
    (update: ScopedUpdate<Parser>, options?: Options) =>
      setValues(
        (old) => ({
          value:
            typeof update === 'function'
              ? (update as (old: ScopedValue<Parser>) => ScopedValue<Parser> | null)(old.value)
              : update,
        }),
        options
      ),
    [setValues]
  )
  return [values.value, setValue]
}
