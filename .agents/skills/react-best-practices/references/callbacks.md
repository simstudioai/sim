# You Might Not Need a Callback

## Read before analyzing

1. https://react.dev/reference/react/useCallback — official docs on when useCallback is actually needed

## The one rule that matters

`useCallback` is only useful when **something observes the reference**. Ask: does anything care if this function gets a new identity on re-render?

Observers that care about reference stability:
- A `useEffect` that lists the function in its deps array
- A `useMemo` that lists the function in its deps array
- Another `useCallback` that lists the function in its deps array
- A child component wrapped in `React.memo` that receives the function as a prop
- A custom hook that documents a referential-stability requirement for the callback

If none of those apply (the function is only called inline, passed to a non-memoized child, or assigned to a native element event), the reference is unobserved and `useCallback` adds overhead with zero benefit.

## Anti-patterns to detect

1. **No observer tracks the reference**: the function is only called inline in the same component, passed to a non-memoized child, or used as a native element handler (`<button onClick={fn}>`; React never compares native element props by reference). Nothing re-runs or bails out based on its identity. Remove `useCallback`.
2. **useCallback with deps that change every render**: if a dep is a plain object/array created inline, or state that changes on every interaction, memoization buys nothing; the function gets a new identity anyway. A mutation object in the deps is this case: leave it out, since `.mutate()` is stable (`react-query.md` "useCallback dependencies").
3. **useCallback wrapping functions that return new objects/arrays**: stable function identity, unstable return value, so memoization is at the wrong level. Use `useMemo` on the return value instead, or restructure.
4. **useCallback with empty deps when deps are needed**: a stale closure that reads initial values forever. This is a correctness bug, not just a performance issue.
5. **Pairing useCallback + React.memo on trivially cheap renders**: if the child renders in under 1ms and re-renders rarely, the memo infrastructure costs more than it saves.
6. **Internal helpers inside custom hooks wrapped for no observer**: functions a hook only calls internally need no `useCallback`. Functions a hook *returns* are wrapped by convention (`hooks.md` Rule 4, matching react.dev); do not flag those for lacking an observer, but still check their dependency arrays (patterns 2-4 apply to them as much as to any other `useCallback`).

## Patterns that are correct

Do not flag:

- Any `useCallback` with an observer from the list above.
- This codebase's ref pattern (`hooks.md` "Structure"): a `useRef` mirror kept current by an effect, and a `useCallback` with empty deps that reads `ref.current` inside instead of the prop.
