// GENERATED — do not edit. Source of truth: mothership worker packages/contracts/src/memory-scope.ts
// Regenerate with `bun run contracts:sync` in the worker.

import { z } from "zod";

export const MemoryScopeRequest = z.object({ chatId: z.uuid() });
export type MemoryScopeRequest = z.infer<typeof MemoryScopeRequest>;
export const MemoryScopeResponse = z.object({
  enabled: z.boolean().default(false),
  userId: z.string().min(1),
  organizationId: z.string().min(1).nullable(),
  workspaceId: z.uuid().nullable(),
  spaceId: z.uuid().nullable().optional(),
  /**
   * The reader's access tokens, sent only where document memory is on for the organization. With
   * none, documents stay off for the turn. A token is `u:<lowercase email>`,
   * `s:<provider>:<tenant>:<subject>`, `g:<provider>:<tenant>:<group>`, `w:<workspace id>` or
   * `o:<organization id>`.
   */
  access: z.object({ tokens: z.array(z.string().min(1).max(500)).min(1).max(2000) }).optional(),
});
