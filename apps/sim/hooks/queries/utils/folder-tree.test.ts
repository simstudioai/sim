import { describe, expect, it } from 'vitest'
import {
  canDuplicateAny,
  disambiguateLabelByFolder,
  findLockedAncestorFolder,
  isFolderEffectivelyLocked,
  isFolderOrAncestorLocked,
  isWorkflowEffectivelyLocked,
} from '@/hooks/queries/utils/folder-tree'
import type { WorkflowFolder } from '@/stores/folders/types'

function makeFolder(overrides: Partial<WorkflowFolder> & { id: string }): WorkflowFolder {
  return {
    id: overrides.id,
    name: overrides.name ?? overrides.id,
    userId: 'user-1',
    workspaceId: 'ws-1',
    parentId: overrides.parentId ?? null,
    color: '#000000',
    isExpanded: false,
    locked: overrides.locked ?? false,
    sortOrder: 0,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    archivedAt: null,
  }
}

describe('isFolderOrAncestorLocked', () => {
  it('short-circuits on cycles instead of looping forever', () => {
    const folders = {
      f1: makeFolder({ id: 'f1', parentId: 'f2' }),
      f2: makeFolder({ id: 'f2', parentId: 'f1' }),
    }
    expect(isFolderOrAncestorLocked('f1', folders)).toBe(false)
  })
})

describe('findLockedAncestorFolder', () => {
  it('returns the closest locked ancestor, not the root', () => {
    const folders = {
      root: makeFolder({ id: 'root', name: 'Root', locked: true }),
      mid: makeFolder({ id: 'mid', name: 'Mid', parentId: 'root', locked: true }),
      leaf: makeFolder({ id: 'leaf', name: 'Leaf', parentId: 'mid' }),
    }
    expect(findLockedAncestorFolder('leaf', folders)?.id).toBe('mid')
  })

  it('short-circuits on cycles instead of looping forever', () => {
    const folders = {
      f1: makeFolder({ id: 'f1', name: 'A', parentId: 'f2' }),
      f2: makeFolder({ id: 'f2', name: 'B', parentId: 'f1' }),
    }
    expect(findLockedAncestorFolder('f1', folders)).toBeNull()
  })
})

describe('isWorkflowEffectivelyLocked', () => {
  it('returns true when an ancestor folder is locked', () => {
    const folders = {
      eng: makeFolder({ id: 'eng', locked: true }),
      be: makeFolder({ id: 'be', parentId: 'eng' }),
    }
    expect(isWorkflowEffectivelyLocked({ locked: false, folderId: 'be' }, folders)).toBe(true)
  })
})

describe('canDuplicateAny', () => {
  const folders = {
    locked: makeFolder({ id: 'locked', locked: true }),
    inside: makeFolder({ id: 'inside', parentId: 'locked' }),
  }

  it('allows a locked folder that is not inside another locked folder', () => {
    expect(canDuplicateAny([], ['locked'], folders)).toBe(true)
  })

  it('refuses items inside a locked folder', () => {
    expect(canDuplicateAny([{ folderId: 'inside' }], ['inside'], folders)).toBe(false)
  })

  it('allows a selection while any item in it can be duplicated', () => {
    expect(canDuplicateAny([{ folderId: 'locked' }, { folderId: null }], [], folders)).toBe(true)
  })
})

describe('isFolderEffectivelyLocked', () => {
  it('returns true when an ancestor folder is locked', () => {
    const folders = {
      eng: makeFolder({ id: 'eng', locked: true }),
      be: makeFolder({ id: 'be', parentId: 'eng' }),
    }
    expect(isFolderEffectivelyLocked({ locked: false, parentId: 'eng' }, folders)).toBe(true)
  })
})

describe('disambiguateLabelByFolder', () => {
  const folders = {
    sales: makeFolder({ id: 'sales', name: 'Sales' }),
    emea: makeFolder({ id: 'emea', name: 'EMEA', parentId: 'sales' }),
  }

  it('appends the full folder path to a colliding name', () => {
    expect(disambiguateLabelByFolder('Leads', 'emea', folders, new Set(['Leads']))).toBe(
      'Leads (Sales / EMEA)'
    )
  })

  it('names the partial path resolved before a missing ancestor', () => {
    const orphaned = {
      be: makeFolder({ id: 'be', name: 'Backend', parentId: 'missing' }),
    }
    expect(disambiguateLabelByFolder('Leads', 'be', orphaned, new Set(['Leads']))).toBe(
      'Leads (Backend)'
    )
  })

  it('short-circuits on cycles instead of looping forever', () => {
    const cyclic = {
      f1: makeFolder({ id: 'f1', name: 'A', parentId: 'f2' }),
      f2: makeFolder({ id: 'f2', name: 'B', parentId: 'f1' }),
    }
    expect(disambiguateLabelByFolder('Leads', 'f1', cyclic, new Set(['Leads']))).toBe(
      'Leads (B / A)'
    )
  })
})
