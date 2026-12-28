'use client'

import { useEffect, useRef } from 'react'
import { ActivityRow, EmptyLine } from '@sim/emcn'
import { Plus } from '@sim/emcn/icons'
import { useParams, useRouter } from 'next/navigation'
import { useQueryState } from 'nuqs'
import { AgentSkillsIcon } from '@/components/icons'
import { QueryLoadError, ResourceNoResults } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
import {
  IntegrationTabs,
  IntegrationTabsHeader,
} from '@/app/workspace/[workspaceId]/components/integration-tabs-header'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import { IntegrationSection } from '@/app/workspace/[workspaceId]/integrations/components/integration-section'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-context'
import {
  skillIdParam,
  skillIdUrlKeys,
  skillSearchParam,
  skillSearchUrlKeys,
} from '@/app/workspace/[workspaceId]/skills/search-params'
import { useSkills } from '@/hooks/queries/skills'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'

const SKILLS_SEARCH_PLACEHOLDER = 'Search skills…'

interface SkillsFallbackProps {
  workspaceId: string
}

/** The Skills page's chrome while its URL state suspends: the tab header, search and New skill. */
export function SkillsFallback({ workspaceId }: SkillsFallbackProps) {
  return (
    <ResourceChromeFallback
      title='Integrations'
      tabs={<IntegrationTabs active='skills' workspaceId={workspaceId} />}
      searchPlaceholder={SKILLS_SEARCH_PLACEHOLDER}
      actions={[{ label: 'New skill', icon: Plus }]}
      loadingLabel='Loading skills…'
    />
  )
}

export function Skills() {
  const params = useParams()
  const router = useRouter()
  const workspaceId = (params?.workspaceId as string) || ''
  const skillsHref = `/workspace/${workspaceId}/skills`

  const skillsQuery = useSkills(workspaceId)
  const data = readableData(skillsQuery)
  const skills = data ?? []
  const { hasEditRole } = useUserPermissionsContext()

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

  const term = searchTerm.trim().toLowerCase()
  const filteredSkills = term
    ? skills.filter(
        (s) => s.name.toLowerCase().includes(term) || s.description.toLowerCase().includes(term)
      )
    : skills

  return (
    <Resource>
      <IntegrationTabsHeader active='skills' workspaceId={workspaceId} />
      <Resource.Options
        search={{
          value: searchTerm,
          onChange: setSearchTerm,
          placeholder: SKILLS_SEARCH_PLACEHOLDER,
        }}
        actions={
          hasEditRole
            ? [
                {
                  id: 'add',
                  label: 'New skill',
                  icon: Plus,
                  onSelect: () => router.push(`${skillsHref}/new`),
                },
              ]
            : []
        }
      />
      <Resource.Body className='gap-8'>
        {skillsQuery.error && (
          <QueryLoadError query={skillsQuery} fallback="Couldn't load skills" />
        )}
        {!data ? null : filteredSkills.length > 0 ? (
          <IntegrationSection>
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
        ) : term ? (
          <EmptyLine>
            <ResourceNoResults
              noun='skills'
              search={searchTerm}
              filterCount={0}
              onClear={() => void setSearchTermParam('')}
            />
          </EmptyLine>
        ) : (
          <EmptyLine>No skills yet</EmptyLine>
        )}
      </Resource.Body>
    </Resource>
  )
}
