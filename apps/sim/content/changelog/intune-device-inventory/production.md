# Microsoft Intune inventory: production record

Status: prepared for publication in the changelog refresh PR.

## Evidence and availability

- [PR #8780](https://github.com/simstudioai/sim/pull/8780), commit `37f5cdf310`, included in [v0.9.15](https://github.com/simstudioai/sim/releases/tag/v0.9.15), published October 8, 2026.
- Checked `blocks/blocks/intune.ts` and the Intune integration guide. Inventory reads, detected applications, and policy status are supported. Restart, lock, and retirement require confirmation; platform support and administrator permissions still apply.
- A work or school account, active Intune tenant license, appropriate role, and administrator consent are required. The release is evidence of self-hosted availability, not proof of rollout to every Cloud organization.

## Media provenance

Captured October 9, 2026 (October 10 UTC), from the running local app at commit `36f91a76e2`. The disposable demo workspace contains a Start block connected to Microsoft Intune. Select List Devices, open additional fields, set the sample filter `complianceState eq 'noncompliant'`, and set Page Size to 100.

Asset: `/changelog/intune-device-filter-v1.jpg`, 1280 × 720 pixels. Direct browser screenshot with the product's light theme and collapsed sidebar. No Microsoft credential is connected, no device query or remote action was executed, and no results or controls were generated. These capture details stay in this production record; the article describes the supported feature. The same capture supplies the share image and opens in the shared image lightbox.

## Editorial review

The article links the canonical integration catalog and exact Intune setup guide, retaining the license, role, and consent requirements. It has its own canonical RSS identity because other stories share v0.9.15. Review its image, public layout, lightbox, links, and mobile view before merging; CI runs content and repository gates.

## Announcement draft

Bring Microsoft Intune device inventory into your agents in Sim. Read managed devices, detected applications, and compliance status to prepare IT reviews. See account requirements and setup: https://www.sim.ai/changelog/intune-device-inventory

Draft only; no announcement has been sent.

## Editorial revision

Revised October 12, 2026, to clarify supported behavior and include selected changes from the same technical release where useful. Every public sentence describes a capability, a meaningful change, or necessary access information. Original dates, release references, RSS identities, and reviewed media are preserved. The `updated` timestamp records the substantive revision. Browser and CI evidence belongs in the revision PR.

Additional v0.9.15 coverage: [Plane, #8660](https://github.com/simstudioai/sim/pull/8660) and [Buffer expansion, #8779](https://github.com/simstudioai/sim/pull/8779). The technical release includes both. Buffer schedule preservation requires the documented keep-current selections; Plane self-hosted support varies by version and action. Ramp remains outside this article pending its separate credential changes.

## Cover refresh — December 3, 2026

- Replaced the article and share cover with `/changelog/inventory-lookout-v1.jpg` (JPEG, 1672 × 941).
- Original AI-generated editorial illustration in the monochrome landscape and architectural style of the newer changelog covers. Alt text explicitly identifies it as an illustration. It contains no product UI and is not evidence of a product action or result.
- Art direction: A sheltered lookout with a row of openings onto a valley.
- Generated at the final dimensions and encoded as an optimized JPEG. Reviewed for composition, readable shapes at small sizes, and absence of fabricated controls, text, or logos.
- Supersedes `/changelog/intune-device-filter-v1.jpg` as the lead/share image. Historical capture evidence above remains a record of the earlier media; product claims and their source evidence are unchanged.
- Publication and correction dates, release references, article wording, and canonical identity are unchanged.
