# You Might Not Need an Effect

## Read before analyzing

1. https://react.dev/learn/you-might-not-need-an-effect

Analyze the scope for the useEffect anti-patterns that page describes. Related fixes live elsewhere: a prop mirrored into state is `state.md` (with the during-render tracker in `hooks.md` "State shape"), and URL state synced into a store or `useState` is `url-state.md`.

## Query-backed forms

When query data supplies the initial values for an editable form, do not copy it into draft state in an Effect. Let an outer component own the read and render its loading state (in the Platform, nothing: loading paints nothing, per `apps/sim/app/(product)/AGENTS.md`), then mount a keyed form child once data exists and initialize its state lazily from props. Key by the resource identity so every related draft, dialog, and upload state resets together when the resource changes. Keep independent queries in the outer component to preserve parallel fetching.
