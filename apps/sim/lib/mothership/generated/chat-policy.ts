// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/chat-policy.ts
// Regenerate with `bun run contracts:sync` in the worker.

import { z } from "zod";

/**
 * A record Sim owns that a chat is about. The worker keeps only this: it reads the record from
 * Sim for every model request and never logs what it read.
 */
export const LiveReference = z.strictObject({
  /** A plain name: it labels the record to the model, outside the text marked as data. */
  type: z
    .string()
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  id: z.string().min(1).max(200),
});
export type LiveReference = z.infer<typeof LiveReference>;

/**
 * What a restricted Assistant chat may do. Sim derives it from the chat for every turn and
 * refuses any other tool itself. The request and the run's stored settings are strict objects, so
 * a worker that predates this refuses the turn instead of running it unrestricted.
 */
export const ChatPolicy = z.strictObject({
  /** The only tools the chat may use. */
  tools: z.array(z.string().min(1).max(64)).max(32),
  /** Bundled guidance that is always part of the chat's instructions. */
  guidance: z.array(z.string().min(1).max(64)).max(4),
  references: z.array(LiveReference).max(4),
});
export type ChatPolicy = z.infer<typeof ChatPolicy>;

export const LiveReferencesRequest = z.strictObject({
  chatId: z.uuid(),
  references: z.array(LiveReference).min(1).max(4),
});
export type LiveReferencesRequest = z.infer<typeof LiveReferencesRequest>;

/** Each requested record as the chat's owner may read it now, in request order. */
export const LiveReferencesResponse = z.object({
  references: z.array(
    LiveReference.extend({
      /**
       * Null when the person may no longer read the record. All but the last part stay the same
       * from one read to the next while the record only grows, so the provider's prompt cache
       * covers them.
       */
      content: z.array(z.string().min(1)).min(1).nullable(),
    }),
  ),
});
export type LiveReferencesResponse = z.infer<typeof LiveReferencesResponse>;
