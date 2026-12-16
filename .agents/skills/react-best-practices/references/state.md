# You Might Not Need State

React Query owns server data, nuqs (URL) owns shareable view-state (tabs, filters, search, sort, pagination, selected id), Zustand owns global client state, and `useState` owns only ephemeral UI (open/closed, hover, local form input). Server data is never copied into `useState` or Zustand: React Query is the single source of truth.

## Read before analyzing

1. https://react.dev/learn/choosing-the-state-structure — 5 principles for structuring state
2. https://tkdodo.eu/blog/dont-over-use-state — never store derived/computed values in state
3. https://tkdodo.eu/blog/putting-props-to-use-state — never mirror props into state via useEffect

## Anti-patterns to detect

1. **Derived state stored in useState**: if a value can be computed from props, other state, or query data, compute it inline during render instead of storing it in state.
2. **Server state copied into useState**: never `useState` + `useEffect` to sync React Query data into local state. Use query data directly. The one exception is a form where users edit server data, built as in `effects.md` "Query-backed forms".
3. **Props mirrored into state**: never `useState(prop)` + `useEffect(() => setState(prop))`. Use the prop directly, reset with a remount `key`, or, for seed-on-transition (a modal opening), adjust during render with the `useState` prev-tracker in `hooks.md` "State shape" (mind its sentinel-on-mount and no-`useRef` rules).
4. **Chained useEffect state updates**: never chain Effects that set state to trigger other Effects. Calculate all derived values in the event handler or inline during render.
5. **Storing objects when an ID suffices**: store `selectedId`, not a copy of the selected object, and derive the object: `items.find(i => i.id === selectedId)`.
6. **State that duplicates Zustand or React Query**: if the data already lives in a store or query cache, don't create a parallel `useState`.
7. **Shareable view-state in useState**: hand off to `url-state.md`.

Hook state shape (one `status` enum instead of contradictory booleans, reading `mutation.isPending` instead of copying it, when a `useState` may become a `useRef`) is in `hooks.md` "State shape"; apply it here too.
