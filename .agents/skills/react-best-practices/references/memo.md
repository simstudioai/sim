# You Might Not Need a Memo

## Read before analyzing

1. https://overreacted.io/before-you-memo/ — two techniques to avoid memo entirely: move state down, lift content up

## Anti-patterns to detect

1. **Wrapping a slow component in React.memo when state can be moved down**: if a component re-renders because of state it doesn't use, move that state into a smaller child component instead of memoizing. The slow component stops re-rendering without memo.
2. **Wrapping in React.memo when children can be lifted up**: if a parent owns state that changes frequently, extract the stateful part and pass the expensive subtree as `children`. Children passed as props don't re-render when the parent's state changes.
3. **useMemo on cheap computations**: filtering or mapping a small array, string concatenation, simple arithmetic don't need memoization. Only memoize when you've measured a performance problem.
4. **useMemo with constantly-changing deps**: if the dependency array changes on every render, useMemo recalculates every time and does nothing. Fix the deps or remove the memo.
5. **useMemo to create objects/arrays passed as props**: before memoizing to prevent child re-renders, check whether the child needs referential stability. If the child doesn't use React.memo or put the value in a dep array, the memo is wasted.
6. **React.memo on components that always receive new props**: if the parent always passes new objects, arrays, or callbacks, React.memo's shallow comparison always fails. Fix the parent instead of memoizing the child.
7. **useMemo for derived state**: a value computed from props or state is computed inline during render. `const fullName = first + ' ' + last` doesn't need useMemo.

## Patterns that are correct

Do not flag:

- A `useMemo` that builds a lookup `Map`/`Set` or a single-pass partition for list rendering (`components.md` "List-render performance").
