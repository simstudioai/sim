'use client'

import { type ReactNode, useEffect, useRef } from 'react'
import { ComposerSubmitButton } from '@sim/emcn'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { useQueryStates } from 'nuqs'
import type { WorkspaceSearchFilters } from '@/lib/api/contracts/knowledge'
import { resourceScopeKey } from '@/lib/core/resource-scope'
import { SearchInputBar } from '@/app/o/[organizationId]/components/search-input-bar'
import {
  organizationDraftKey,
  SEARCH_QUERY_DRAFT_SURFACE,
} from '@/app/o/[organizationId]/home/drafts'
import {
  organizationHomeParsers,
  organizationHomeUrlKeys,
} from '@/app/o/[organizationId]/home/search-params'
import { useOrganizationContext } from '@/app/o/[organizationId]/providers/organization-provider'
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
  const surfaceDraftKey = (surface: string) =>
    organizationDraftKey(userId, organization.id, surface)
  const queryDraftKey = (query: string) =>
    surfaceDraftKey(`${SEARCH_QUERY_DRAFT_SURFACE}${encodeURIComponent(query)}`)
  const latestDraftKey = surfaceDraftKey('search')
  const latestDraft = useMothershipDraftsStore((state) => state.drafts[latestDraftKey])
  const ownerQuery = initialValue || latestDraft?.searchQuery || ''
  const draftKey = queryDraftKey(ownerQuery)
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
    clearDraft(queryDraftKey(text.trim()))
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

  return (
    <>
      <SearchInputBar
        inputRef={inputRef}
        value={value}
        disabled={!hydrated}
        onChange={setValue}
        onSubmit={() => submit()}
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
  const queryClient = useQueryClient()
  const [{ q }, setParams] = useQueryStates(organizationHomeParsers, organizationHomeUrlKeys)
  const submit = (draft: string) => {
    const next = draft.trim()
    if (!next) return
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
    <SearchResultsView
      composer={<SearchField key={q} userId={userId} initialValue={q} onSubmit={submit} />}
      header={header}
      firstName={firstName}
      query={q.trim()}
      onSummarize={onSummarize}
      onAskAssistant={onSummarize}
      onClearSearch={() => void setParams({ q: null })}
    />
  )
}
