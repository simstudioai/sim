---
description: SEO and GEO guidelines for the landing page
paths:
  - "apps/sim/app/(landing)/**/*.tsx"
  - "apps/sim/content/**/*.mdx"
---

# Landing Page SEO and GEO

## SEO

- One `<h1>` per page, in the hero. The brand is carried by the title tag, meta description, and hero `sr-only` summary, so the H1 leads with the non-brand keywords people search ("AI workspace", "AI agents"), not "Sim is the".
- Headings never skip a level (H1 hero → H2 section → H3 item). Use semantic landmarks; every section is `<section id="…" aria-labelledby="…-heading">`. Decorative and animated elements are `aria-hidden`.
- Internal navigation is Next `<Link>` with a real `href`, never `onClick`. External links get `rel="noopener noreferrer"`.
- JSON-LD (`Organization`, `WebSite`, `WebApplication`, `FAQPage` when there's an FAQ) comes from a server component (`app/(landing)/components/home-structured-data/`); keep `featureList` in sync with the features the page shows.

## GEO

- Answer-first: each section's H2 and first paragraph directly answer a question someone would ask an AI ("What is Sim?", "How much does Sim cost?").
- Every feature card and pricing tier is independently quotable, naming "Sim" as the subject, never "the platform", "our tool", or a bare pronoun.
- The hero's `sr-only` summary (~50 words) is the first text in its DOM: its first 150 characters name "Sim", "AI workspace", and "AI agents". The visible headline names "AI agents".
- Use concrete, true, shipped numbers over vague claims.

## Citations (`/library`, `/blog`, `/comparisons`)

Citations, quotations, and statistics most lift AI-answer visibility (Aggarwal et al., KDD 2024), and sourcing makes a claim checkable.

- Every third-party fact (pricing, limits, availability, licensing, certifications) links its primary source (the vendor's own page, docs, changelog, or license), not a roundup, which is second-hand and ages badly.
- 3–5 internal links per library post to genuinely related entries; zero is a dead end.
- Never fabricate a citation. If a number can't be sourced, cut it.

## Freshness

Answer engines and readers weight recency; the visible and structured dates must agree and be real.

- Emit `dateModified` exactly once per document, and show the reader the same date ("Last verified" on comparisons, "Updated" on posts). Show a modified date only when it differs from the publish date.
- Bump the date only on a substantive edit: date-washing degrades the signal for every page on the domain.
- Comparison facts are dated per fact (`asOf` in `lib/compare/data`); re-checking a fact means updating its `asOf`, which flows to the visible date, JSON-LD, and sitemap.
