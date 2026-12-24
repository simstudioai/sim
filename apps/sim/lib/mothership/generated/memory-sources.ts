// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/memory-sources.ts
// Regenerate with `bun run contracts:sync` in the worker.

import { z } from "zod";

/**
 * `POST /api/memories/sources`: Sim reports what each account its crawler is bound to can see in
 * its integrations, and the documents there, so the assistant can search and cite them for the
 * people who can open them. Every item is safe to repeat.
 */
const itemId = z.string().min(1).max(200);
/**
 * Integrations whose items are never kept, only their places: what is in them is read live. A
 * `save`, `remove` or `retag` from one is `refused`.
 */
export const TOPOLOGY_ONLY_PROVIDERS = ["slack", "google-drive", "jira"] as const;
const provider = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/);
const tenant = z.string().min(1).max(200);
const externalId = z.string().min(1).max(500);
const type = z.string().min(1).max(80);
const version = z.string().min(1).max(200);
/** A connected account: `s:<provider>:<tenant>:<subject>`. */
const account = z
  .string()
  .max(500)
  .regex(/^s:[^\n:]+:[^\n:]+:[^\n]+$/);
/** The accounts seen able to open a document. Never empty: one nobody can open is removed. */
const access = z.array(account).min(1).max(2000);
/** When Sim read the source, so an item that arrives late, or again, is `stale` instead of undoing
 * a newer one. Sent again, an item keeps the time it was first read with. */
const observedAt = z.iso.datetime().max(40);
/** A place is named by its type and id together. */
const place = z.strictObject({ type, externalId });
/**
 * A document over 100,000 characters is sent in parts: the first under the document's own
 * `externalId`, part n under `<externalId>#n`, saved and removed with `partOf` set to the
 * document's. An item that names the document covers every part of it.
 */
const partOf = externalId.optional();

export const SourceItem = z.discriminatedUnion("action", [
  /** One page of the places one account can see: places only, as a document's access travels with it. */
  z.strictObject({
    itemId,
    action: z.literal("observe"),
    provider,
    tenant,
    account,
    /** The person who owns the account. */
    user: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
    observedAt,
    /** When the run began, the same on each of its pages. */
    runStartedAt: observedAt,
    /** The run has listed everything the account can see in the tenant: what it was seen to see
     * there before the run began, and not in this run, goes. */
    complete: z.boolean().optional(),
    nodes: z
      .array(
        z.strictObject({
          type,
          externalId,
          /** Left out, the place is at the top of its tenant. */
          parent: place.optional(),
          name: z.string().min(1).max(1000),
          /** A place's own details. Only `description`, `topic` and `purpose` are kept; the rest
           * are dropped. */
          meta: z.record(z.string().max(80), z.string().max(1000)).optional(),
          version,
        }),
      )
      .max(500),
  }),
  z.strictObject({
    itemId,
    action: z.literal("save"),
    provider,
    tenant,
    type,
    externalId,
    partOf,
    version,
    observedAt,
    /** When the document last changed at its source, which is the date it is shown with. Left out,
     * it is shown with `observedAt`. */
    modifiedAt: observedAt.optional(),
    title: z.string().max(1000),
    content: z.string().min(1).max(100_000),
    sourceUrl: z.url().max(2000).optional(),
    place: place.optional(),
    /** Still changing: the document may change again soon. */
    open: z.boolean(),
    access,
  }),
  /** The document, or with `partOf` one part of it, is gone at the source. */
  z.strictObject({
    itemId,
    action: z.literal("remove"),
    provider,
    tenant,
    externalId,
    partOf,
    observedAt,
  }),
  /** Who can open the document, every part of it, changed, and its content did not. */
  z.strictObject({
    itemId,
    action: z.literal("retag"),
    provider,
    tenant,
    externalId,
    access,
    observedAt,
  }),
  /**
   * The account's access was confirmed recently enough to be relied on until then, at most a day
   * ahead. What is reached through an account that isn't (never vouched for, or past it) is shown to
   * no one, so one stale account hides only its own. A later `until` wins.
   */
  z.strictObject({
    itemId,
    action: z.literal("fresh"),
    account,
    until: z.iso.datetime().max(40),
  }),
  /** The account opted out, was disconnected, or its owner left: all it saw goes, and it no longer
   * opens any document. A document no other account can open goes too. */
  z.strictObject({
    itemId,
    action: z.literal("forget"),
    provider,
    tenant,
    account,
    observedAt,
  }),
]);
export type SourceItem = z.infer<typeof SourceItem>;

export const SourceBatchInput = z.strictObject({
  organizationId: z.string().min(1).max(200),
  items: z.array(SourceItem).min(1).max(200),
});
export type SourceBatchInput = z.infer<typeof SourceBatchInput>;

export const SourceBatchResult = z.object({
  results: z.array(
    z.object({
      itemId,
      outcome: z.enum([
        "applied",
        /** It already said so. */
        "unchanged",
        /** Something newer is already known about it. */
        "stale",
        /** A `retag` of a document that is not there: read it again and save it. A save read before
         * the retag is `stale`. */
        "missing",
        /** It can never be taken as it is. */
        "refused",
        /** Documents are off for the organization; nothing was written. Where memory runs, a
         * `forget`, a `retag` and a whole document's `remove` still apply to what it already
         * holds, so they don't answer this. */
        "off",
      ]),
    }),
  ),
});
export type SourceBatchResult = z.infer<typeof SourceBatchResult>;
