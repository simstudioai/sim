// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/memory-import.ts
// Regenerate with `bun run contracts:sync` in the worker.

import { z } from "zod";

/**
 * `POST /api/memories/import`: Sim's import job saves or removes one memory of a person's, at their
 * own level for the organization (D142). One record per call; repeating a call is safe. A save whose
 * answer never came may still land, so a removal of the same record waits five minutes after it:
 * sooner, it can find nothing, answer `removed`, and the save then lands.
 */
const importedMemory = {
  version: z.literal(1),
  userId: z.string().min(1).max(200),
  organizationId: z.string().min(1).max(200),
  /** The memory's id, chosen by Sim and the same on every call about it. */
  recordId: z.uuid(),
  /** Where the memory lives outside Sim: the same on every call about it, removals included. */
  source: z.strictObject({
    connector: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
    /** Visible ASCII, without spaces or `@`. */
    document: z.string().regex(/^[!-?A-~]{1,200}$/),
  }),
};

export const MemoryImportInput = z.discriminatedUnion("action", [
  z.strictObject({
    ...importedMemory,
    action: z.literal("save"),
    document: z.strictObject({
      /**
       * The memory's own name, whole: memory cuts it to what it keeps. Left out when it has none,
       * and memory titles it by its text.
       */
      title: z.string().min(1).max(100_000).optional(),
      kind: z.string().min(1).max(80),
      /** `assertion` for what the person stated, `inference` for what a tool concluded. */
      status: z.enum(["assertion", "inference"]),
      summary: z.string().max(1200),
      content: z.string().min(1).max(100_000),
      sources: z
        .array(
          z.strictObject({
            reference: z.string().min(1).max(500),
            /** Not part of whether the document changed. */
            observedAt: z.iso.datetime().max(40),
            coverage: z.string().max(500),
          }),
        )
        .min(1)
        .max(10),
    }),
  }),
  z.strictObject({ ...importedMemory, action: z.literal("remove") }),
]);
export type MemoryImportInput = z.infer<typeof MemoryImportInput>;

export const MemoryImportResult = z.object({
  outcome: z.enum([
    /** The memory now holds this document. */
    "saved",
    /** It already did. */
    "unchanged",
    /** It is not there: this call deleted it, or it never was. */
    "removed",
    /** Its id was deleted before this call, as far as Sim can tell by the person. The id stays so
     * until offboarding erases the person's memory (D106), its deleted ids included. */
    "deleted",
    /** Someone changed it in Sim since the import wrote it, so it was left as it is. */
    "kept_sim_version",
    /** Private memory is off for this person; nothing was read or written. */
    "off",
  ]),
  /** The revision the memory is at; null when there is none, or memory is off. */
  revision: z.number().int().positive().nullable(),
});
export type MemoryImportResult = z.infer<typeof MemoryImportResult>;

/** The `code` of a refusal. `invalid_document` (400) is final for this document; the rest (503)
 * are worth another call later. */
export const MemoryImportRefusal = z.enum([
  /** The document does not fit memory's limits. */
  "invalid_document",
  /** Offboarding erased this person's memory minutes ago. */
  "memory_erased",
  /** Something else changed the memory on every try; nothing of this call is still pending. */
  "memory_contended",
  /** Not confirmed: a write may have landed, or may still. */
  "memory_unavailable",
]);
export type MemoryImportRefusal = z.infer<typeof MemoryImportRefusal>;
