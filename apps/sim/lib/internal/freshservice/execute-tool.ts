import { executeFreshserviceWrite } from '@/lib/internal/freshservice/operations'
import { createFreshworksToolHandler } from '@/lib/internal/freshworks/attachment-write'

/** Freshservice writes that can carry files, which are read here rather than in the request. */
export const executeFreshserviceTool = createFreshworksToolHandler({
  label: 'Freshservice',
  execute: executeFreshserviceWrite,
})
