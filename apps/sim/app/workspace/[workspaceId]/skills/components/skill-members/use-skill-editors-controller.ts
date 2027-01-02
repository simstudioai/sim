'use client'

import { useCallback, useMemo } from 'react'
import type { AddPeopleTarget } from '@/components/permissions'
import type { LoadErrorQuery } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
import type { SkillEditor } from '@/lib/api/contracts'
import { useRemoveSkillMember, useSkillMembers, useUpsertSkillMember } from '@/hooks/queries/skills'

const NO_EDITORS: SkillEditor[] = []

export interface SkillEditorsController {
  editors: SkillEditor[]
  editorsLoading: boolean
  /** The roster read, for its load notice; the roster stays on screen unless the read was refused. */
  editorsQuery: LoadErrorQuery
  /** Lowercased emails already on the roster (incl. workspace admins) — feeds the Add People modal. */
  existingEditorEmails: Set<string>
  addEditor: (target: AddPeopleTarget) => Promise<unknown>
  /** Rejects on failure, so the confirm that asked shows why. */
  removeEditor: (userId: string) => Promise<unknown>
}

interface UseSkillEditorsControllerParams {
  skillId: string
  workspaceId: string
  /** Gate the roster fetch off (e.g. built-in template skills have no editors). */
  enabled?: boolean
}

/**
 * Data + mutation controller behind the skill editor surfaces (the detail
 * page's Skill Editors section and the Share modal): exposes the roster —
 * explicit editors plus derived workspace admins — and the add/remove actions.
 * Renderers own only chrome.
 */
export function useSkillEditorsController({
  skillId,
  workspaceId,
  enabled = true,
}: UseSkillEditorsControllerParams): SkillEditorsController {
  const membersQuery = useSkillMembers(skillId, { enabled })
  const data = readableData(membersQuery)
  const editors = data ?? NO_EDITORS
  const { mutateAsync: upsertEditorAsync } = useUpsertSkillMember()
  const { mutateAsync: removeEditorAsync } = useRemoveSkillMember()

  const existingEditorEmails = useMemo(
    () => new Set(editors.map((editor) => (editor.userEmail ?? '').toLowerCase()).filter(Boolean)),
    [editors]
  )

  const addEditor = useCallback(
    (target: AddPeopleTarget) => upsertEditorAsync({ skillId, workspaceId, userId: target.userId }),
    [upsertEditorAsync, skillId, workspaceId]
  )

  const removeEditor = useCallback(
    (userId: string) => removeEditorAsync({ skillId, workspaceId, userId }),
    [removeEditorAsync, skillId, workspaceId]
  )

  return {
    editors,
    editorsLoading: membersQuery.isPending,
    editorsQuery: membersQuery,
    existingEditorEmails,
    addEditor,
    removeEditor,
  }
}
