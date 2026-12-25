---
description: Frontend contract for the Platform, EMCN, the desktop renderer and legacy UI
paths:
  - "apps/sim/app/(product)/**"
  - "apps/sim/app/(deployed-chat)/**"
  - "apps/sim/app/(auth)/**"
  - "apps/sim/app/(site)/**"
  - "apps/sim/app/(interfaces)/**"
  - "apps/sim/app/_shell/**"
  - "apps/sim/components/**"
  - "apps/sim/ee/**/*.tsx"
  - "apps/sim/hooks/**"
  - "apps/sim/stores/**"
  - "apps/desktop/src/renderer/**"
  - "packages/emcn/**"
  - "packages/emcn-platform/**"
  - "packages/emcn-auth/**"
  - "packages/emcn-docs/**"
  - "packages/emcn-legacy/**"
---

# Frontend

Read [the frontend contract](../../apps/sim/app/(product)/AGENTS.md) before editing any of these files: it is the one set of rules for the Platform, EMCN, the desktop renderer and legacy UI, and `check:platform-design`, `check:platform-css` and `check:emcn-surface` enforce it. Build, change or review UI with the `implement-platform` skill, and write React (effects, state, memo, React Query, URL state, stores, list order) with the `react-best-practices` skill.
