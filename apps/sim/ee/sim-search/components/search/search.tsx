'use client'

import { type ReactNode, useEffect, useRef } from 'react'
import { cn, ComposerSubmitButton } from '@sim/emcn'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { useQueryStates } from 'nuqs'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { resourceScopeKey } from '@/lib/core/resource-scope'
import { SearchInputBar } from '@/app/o/[organizationId]/components/search-input-bar'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
import {
  organizationSearchParsers,
  organizationSearchUrlKeys,
} from '@/app/o/[organizationId]/search/search-params'
import { useSearchHistoryActions } from '@/app/workspace/[workspaceId]/home/components/message-content/components/source-history-context'
import { RESOURCE_HEADER_CLASSES } from '@/app/workspace/[workspaceId]/home/components/mothership-view/components/resource-tabs/resource-tab-controls'
import { MicButton } from '@/app/workspace/[workspaceId]/home/components/user-input/components/mic-button/mic-button'
import { MicrophonePermissionHelp } from '@/app/workspace/[workspaceId]/home/components/user-input/components/microphone-permission-help/microphone-permission-help'
import { SearchResultsView } from '@/ee/sim-search/components/search/search-results-view'
import { knowledgeKeys } from '@/hooks/queries/utils/knowledge-keys'
import { useHydrated } from '@/hooks/use-hydrated'
import { useVoiceInput } from '@/hooks/use-voice-input'
import { useMothershipDraftsStore } from '@/stores/mothership-drafts/store'

interface SearchFieldProps {
  userId: string
  initialValue: string
  onSubmit: (value: string) => void
}

/** Search commits a query on submit while retaining an independent editable draft. */
function SearchField({ userId, initialValue, onSubmit }: SearchFieldProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const hydrated = useHydrated()
  const { organization } = useOrganizationContext()
  const queryClient = useQueryClient()
  const queryKey = knowledgeKeys.searchQuery(
    resourceScopeKey({ kind: 'organization', organizationId: organization.id }),
    initialValue.trim(),
    userId
  )
  const isSearching = useIsFetching({ queryKey }) > 0
  const latestDraftKey = `${userId}:organization:${organization.id}:search`
  const latestDraft = useMothershipDraftsStore((state) => state.drafts[latestDraftKey])
  const ownerQuery = initialValue || latestDraft?.searchQuery || ''
  const draftKey = `${latestDraftKey}:query:${encodeURIComponent(ownerQuery)}`
  const draft = useMothershipDraftsStore((state) => state.drafts[draftKey])
  const value =
    draft?.text ?? (latestDraft?.searchQuery === ownerQuery ? latestDraft.text : initialValue)
  const setValue = (text: string) => {
    const { setDraft } = useMothershipDraftsStore.getState()
    const payload = { text, searchQuery: ownerQuery }
    setDraft(draftKey, payload)
    setDraft(latestDraftKey, payload)
  }
  const submit = (text = value) => {
    if (!text.trim() || (isSearching && text.trim() === initialValue.trim())) return
    const { clearDraft } = useMothershipDraftsStore.getState()
    if (text.trim() === value.trim()) {
      clearDraft(draftKey)
      if (latestDraft?.searchQuery === ownerQuery) clearDraft(latestDraftKey)
    }
    clearDraft(`${latestDraftKey}:query:${encodeURIComponent(text.trim())}`)
    onSubmit(text)
  }
  const voice = useVoiceInput({
    organizationId: organization.id,
    getValue: () => value,
    onChange: setValue,
  })
  const canSubmit = hydrated && value.trim().length > 0

  useEffect(() => {
    if (hydrated) inputRef.current?.focus()
  }, [hydrated])

  const field = (
    <SearchInputBar
      inputRef={inputRef}
      value={value}
      disabled={!hydrated}
      onChange={setValue}
      onSubmit={() => submit()}
      floating={!initialValue.trim()}
      voiceControl={
        voice.isSupported && (
          <MicButton
            audioLevels={voice.audioLevels}
            isListening={voice.isListening}
            onToggle={voice.toggleListening}
          />
        )
      }
      submitControl={
        <ComposerSubmitButton
          running={isSearching}
          onStop={() => void queryClient.cancelQueries({ queryKey })}
          canSubmit={canSubmit}
          onSubmit={submit}
          submitLabel='Search'
          stopLabel='Stop search'
          aria-busy={isSearching}
        />
      }
    />
  )
  return (
    <>
      {field}
      <MicrophonePermissionHelp
        open={voice.permissionHelpOpen}
        onOpenChange={voice.setPermissionHelpOpen}
      />
    </>
  )
}

interface SearchModeProps {
  userId: string
  firstName?: string
  /** Home's header row: the mode switch and New search. */
  header?: ReactNode
  onSummarize?: (message: string, filters: WorkspaceSearchFilters) => void
}

/** Home's Search mode: document results for the query in the URL, under Home's header row. */
export function SearchMode({ userId, firstName, header, onSummarize }: SearchModeProps) {
  const { organization } = useOrganizationContext()
  const { recordQuery } = useSearchHistoryActions()
  const queryClient = useQueryClient()
  const [{ q }, setParams] = useQueryStates(organizationSearchParsers, organizationSearchUrlKeys)
  const submit = (draft: string) => {
    const next = draft.trim()
    if (!next) return
    recordQuery(next)
    if (next === q.trim()) {
      void queryClient.invalidateQueries({
        queryKey: knowledgeKeys.searchQuery(
          resourceScopeKey({ kind: 'organization', organizationId: organization.id }),
          next,
          userId
        ),
      })
    } else {
      void setParams({ q: next })
    }
  }
  return (
    <>
      {header && (
        <div className={cn(RESOURCE_HEADER_CLASSES.layout, RESOURCE_HEADER_CLASSES.content)}>
          {header}
        </div>
      )}
      <div className='flex min-h-0 min-w-0 flex-1 flex-col'>
        <SearchResultsView
          composer={<SearchField key={q} userId={userId} initialValue={q} onSubmit={submit} />}
          firstName={firstName}
          query={q.trim()}
          onSummarize={onSummarize}
          onAskAssistant={onSummarize}
        />
      </div>
    </>
  )
}
