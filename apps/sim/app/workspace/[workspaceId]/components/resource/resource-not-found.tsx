import { ErrorShell } from '@/app/workspace/[workspaceId]/components/error'

interface ResourceNotFoundProps {
  title: string
  description: string
}

/**
 * Full-page screen for a resource that could not be loaded and has no shell left to
 * draw — a knowledge base or a document that was deleted or moved.
 *
 * Distinct from the `emptyState` slot on {@link Resource.Table}: that one keeps the
 * chrome and reports a failure *within* a page that still exists. This replaces the
 * page, so it is only right when the thing the page is about is the thing that is gone.
 */
export function ResourceNotFound({ title, description }: ResourceNotFoundProps) {
  return <ErrorShell title={title} description={description} />
}
