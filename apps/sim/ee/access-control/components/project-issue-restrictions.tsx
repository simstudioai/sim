'use client'

import { activityListClass, CheckboxRow, OverflowText } from '@sim/emcn'
import { isApiClientError, isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsListPagination } from '@/app/workspace/[workspaceId]/settings/components/settings-list-pagination'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useProjects } from '@/hooks/queries/projects'

interface ProjectIssueRestrictionsProps {
  organizationId: string
  value: string[]
  onChange: (value: string[]) => void
}

/**
 * Project choices use the authorized inventory; policy remains enforced at the
 * application boundary.
 */
export function ProjectIssueRestrictions({
  organizationId,
  value,
  onChange,
}: ProjectIssueRestrictionsProps) {
  const projects = useProjects(organizationId)
  if (
    !projects.isEnabled ||
    projects.isPending ||
    (isApiClientError(projects.error) && projects.error.status === 503)
  ) {
    return null
  }
  const projectsBlocked = isBlockingQueryError(projects)
  const choices = projectsBlocked
    ? []
    : (projects.data?.pages.flatMap((page) => page.projects) ?? [])
  if (!projects.error && choices.length === 0) return null
  const selected = new Set(value)
  return (
    <SettingsSection label='Project issues'>
      <p className='text-caption text-[var(--text-muted)]'>
        People in this group need access to every active environment of a selected project to use
        its Issues
      </p>
      {projects.error && (projectsBlocked || !projects.isFetchNextPageError) && (
        <SettingsQueryErrorState
          error={projects.error}
          fallback="Couldn't load projects"
          isRetrying={projects.isRefetching}
          onRetry={() => void projects.refetch()}
        />
      )}
      {choices.length > 0 && (
        <ul className={activityListClass}>
          {choices.map((project) => (
            <li key={project.id}>
              <CheckboxRow
                id={`project-issues-${project.id}`}
                checked={selected.has(project.id)}
                onCheckedChange={(checked) =>
                  onChange(
                    checked === true
                      ? [...new Set([...value, project.id])]
                      : value.filter((id) => id !== project.id)
                  )
                }
              >
                <OverflowText label={project.name} className='text-sm' />
              </CheckboxRow>
            </li>
          ))}
        </ul>
      )}
      <SettingsListPagination
        hasNextPage={!projectsBlocked && projects.hasNextPage}
        isFetchingNextPage={projects.isFetchingNextPage}
        isFetchNextPageError={projects.isFetchNextPageError}
        error={projects.error}
        fetchNextPage={projects.fetchNextPage}
        fallback="Couldn't load more projects"
      />
    </SettingsSection>
  )
}
