import { executeFreshdeskWrite } from '@/lib/internal/freshdesk/operations'
import { createFreshworksToolHandler } from '@/lib/internal/freshworks/attachment-write'

/** Freshdesk writes that can carry files, which are read here rather than in the request. */
export const executeFreshdeskTool = createFreshworksToolHandler({
  label: 'Freshdesk',
  execute: executeFreshdeskWrite,
})
