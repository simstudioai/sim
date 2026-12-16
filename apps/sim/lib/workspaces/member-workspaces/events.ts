/** Creates one member's member workspace; enqueued when they join an organization that has them on. */
export const MEMBER_WORKSPACE_ENSURE_EVENT = 'workspaces.member-workspace.ensure'

/** Walks every member of an organization once its member workspaces are turned on. */
export const MEMBER_WORKSPACE_BACKFILL_EVENT = 'workspaces.member-workspace.backfill'
