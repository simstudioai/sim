'use client'

import { useEffect, useRef } from 'react'
import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import dynamic from 'next/dynamic'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { AgentSkillsIcon } from '@/components/icons'
import { ResourceNoResults } from '@/components/resource-states'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { IntegrationTabsHeader } from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceOptions } from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { READING_OPTIONS_CLASS } from '@/app/workspace/[workspaceId]/components/resource/reading-column'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import {
  skillIdParam,
  skillIdUrlKeys,
  skillSearchParam,
  skillSearchUrlKeys,
} from '@/app/workspace/[workspaceId]/skills/search-params'
import { useSkills } from '@/hooks/queries/skills'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useUserPermissions } from '@/hooks/use-user-permissions'

const SKILLS_LABEL = 'Skills'

/** Split out so the integration catalog it draws stays off this page's first load. */
const ShowcaseWithExplore = dynamic(
  () =>
    import('@/app/workspace/[workspaceId]/integrations/components/showcase-with-explore').then(
      (m) => m.ShowcaseWithExplore
    ),
  { ssr: false, loading: () => <div className='h-36' /> }
)

export function Skills() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = (params?.workspaceId as string) || ''
  const skillsHref = `/workspace/${workspaceId}/skills`

  const skillsQuery = useSkills(workspaceId)
  const { error, isFetching, refetch } = skillsQuery
  const data = isBlockingQueryError(skillsQuery) ? undefined : skillsQuery.data
  const skills = data ?? []
  // The host context, not the socket-aware permissions provider: skills save over HTTP, and the
  // provider would pull the realtime client into this page.
  const { canEdit } = useUserPermissions(useWorkspaceHostContext().viewer.permission)

  const [searchTerm, setSearchTermParam] = useQueryState(skillSearchParam.key, {
    ...skillSearchParam.parser,
    ...skillSearchUrlKeys,
  })
  const [legacySkillId, setLegacySkillId] = useQueryState(skillIdParam.key, {
    ...skillIdParam.parser,
    ...skillIdUrlKeys,
  })
  /**
   * Legacy deep links opened the edit modal via `?skillId=`; skills now have a
   * dedicated detail page. Redirect once, stripping the param.
   */
  const redirectedLegacyId = useRef(false)
  useEffect(() => {
    if (!legacySkillId || redirectedLegacyId.current) return
    redirectedLegacyId.current = true
    setLegacySkillId(null, { history: 'replace' })
    router.replace(`${skillsHref}/${legacySkillId}`)
  }, [legacySkillId, setLegacySkillId, router, skillsHref])

  /**
   * The input is controlled directly by the instant nuqs value; only the URL
   * write is debounced. Filtering below is cheap in-memory over a small list,
   * so it reads the instant value too.
   */
  const setSearchTerm = useDebouncedSearchSetter(setSearchTermParam)

  const filteredSkills = skills.filter((s) => {
    if (!searchTerm.trim()) return true
    const searchLower = searchTerm.trim().toLowerCase()
    return (
      s.name.toLowerCase().includes(searchLower) ||
      s.description.toLowerCase().includes(searchLower)
    )
  })

  const showNoResults = searchTerm.trim() && filteredSkills.length === 0

  return (
    <div className='flex h-full flex-col bg-[var(--bg)]'>
      <IntegrationTabsHeader
        active='skills'
        workspaceId={workspaceId}
        actions={
          canEdit
            ? [
                {
                  id: 'add',
                  label: 'New skill',
                  icon: Plus,
                  onSelect: () => router.push(`${skillsHref}/new`),
                  disabled: !data,
                },
              ]
            : []
        }
      />
      <Resource.Body width='reading' className='gap-6 pt-4'>
        <ShowcaseWithExplore prompt='Explain the skills in Sim and which ones I should add to my agents.' />
        <div className={READING_OPTIONS_CLASS}>
          <ResourceOptions
            inset={false}
            search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search skills…' }}
          />
        </div>
        <div className='flex flex-col gap-8'>
          {error && (
            <SettingsQueryErrorState
              error={error}
              fallback="Couldn't load skills"
              isRetrying={isFetching}
              onRetry={() => void refetch()}
            />
          )}
          {!data ? null : filteredSkills.length > 0 ? (
            <IntegrationSection label={SKILLS_LABEL}>
              {filteredSkills.map((s) => (
                <ActivityRow
                  key={s.id}
                  leading={<AgentSkillsIcon />}
                  title={s.name}
                  detail={s.description || undefined}
                  href={`${skillsHref}/${s.id}`}
                />
              ))}
            </IntegrationSection>
          ) : showNoResults ? (
            <EmptyLine>
              <ResourceNoResults
                noun='skills'
                search={searchTerm}
                filterCount={0}
                onClear={() => void setSearchTermParam('')}
              />
            </EmptyLine>
          ) : skills.length === 0 ? (
            <EmptyLine>No skills yet</EmptyLine>
          ) : null}
        </div>
      </Resource.Body>
    </div>
  )
}
