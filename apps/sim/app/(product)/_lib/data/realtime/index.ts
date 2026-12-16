/**
 * The workspace's shared realtime socket: the provider the workspace layout mounts once, and the
 * hook the live tabs read it through.
 */

export { useSocket } from '@/components/workspace-providers/socket-provider'
export { WorkspaceRealtime } from '@/app/(product)/_lib/data/realtime/workspace-realtime'
