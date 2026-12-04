---
description: UI copy conventions — no default subtitles or helper text under headings, labels, cards, or settings
paths:
  - "apps/sim/**/*.tsx"
  - "packages/emcn/**/*.tsx"
---

# UI Copy

On product surfaces (settings rows, modals, panels, cards, list rows, empty states, fields, section headers), don't add subtitles, helper text, or descriptions under a heading or label by default. `<h3>API Keys</h3>` needs no "Manage your API keys." line. If a heading needs a subtitle to be understood, fix the heading. Marketing surfaces follow `constitution.md`.

Supporting copy earns its place only when it carries what the label can't and its absence would cause a mistake:

- irreversible consequences ("This cannot be undone.");
- a non-obvious format, unit, or bound ("Comma-separated. Max 50 domains.");
- a security or access implication ("This key is shown once and grants full workspace access.");
- state the user can't otherwise see ("Inherited from your organization's policy.");
- instruction that advances a flow ("We sent a 6-digit code to you@example.com.").

Settings section descriptions in `components/settings/navigation.ts` are the carve-out: they're the only thing distinguishing adjacent nav entries. Everything else on a settings page follows the default.

Description and hint slots on shared components are optional and reserve no space when omitted. Ship a new shared component without one; add it only when a real caller meets the bar above.
