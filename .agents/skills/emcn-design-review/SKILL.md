---
name: emcn-design-review
description: Review UI code for alignment with the emcn design system — components, tokens, patterns, and conventions
argument-hint: "[scope] [fix=true|false]"
---

# EMCN Design Review

Arguments:
- scope: what to review (default: your current changes). Examples: "diff to staging", "PR #123", "src/components/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

## Steps

1. Read the emcn barrel `packages/emcn/src/index.ts` (and `packages/emcn/src/icons/index.ts` for icons) to know what exists, and `apps/sim/app/_styles/globals.css` for tokens.
2. Review the scope against `.claude/rules/emcn-components.md`, `.claude/rules/sim-styling.md`, and the rules below.
3. If fix=true, apply the fixes; if fix=false, propose them without applying.

## Rules

- Colors through CSS variables (`text-[var(--text-body)]`), never Tailwind semantics (`text-muted-foreground`) or hardcoded colors (`text-gray-500`, `#333`, `rgb()`).
- z-index through the `--z-*` tokens, never `z-[N]`.
- Raw `<button>`/`<input>` or legacy `Input`/`Textarea`/`Modal` → the chip components (`ChipInput`, `ChipTextarea`, `ChipModal`).
- Conditional classes through `cn()`, never a template-literal `className`.
- Notifications are `toast.success()` / `toast.error()` / `toast()` from `@sim/emcn`, never custom UI.
- Badge variants: `red` error/failed, `gray-secondary` metadata/roles, `type` type annotations, `green` success/active, `gray` neutral, `amber` processing, `orange` paused, `blue` info; `dot` for status indicators.
- Icons default to `size-[14px]` and `text-[var(--text-icon)]`; scale 14 > 16 > 12 > 20px. Flag `h-[Npx] w-[Npx]` pairs for the `size-*` shorthand.
- Mobile: check 320px and 390px with touch. No hover-only actions, 44px targets, 16px editable text, `mobileIconOnly` for familiar toolbar actions (keep labels on ambiguous ones), overlays fit `dvh`, no stray horizontal scroll, desktop geometry unchanged.
