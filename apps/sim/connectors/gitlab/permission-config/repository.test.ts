import { describe, expect, it } from 'vitest'
import {
  gitLabPermissionData,
  prepareGitLabPermissions,
  readGitLabPermissionMetadata,
} from '@/connectors/gitlab/permission-config/repository'

const files = {
  mode: 'csv' as const,
  userMapping: {
    filename: 'users.csv',
    content: 'user_id,email\n1,alice@example.com\n2,bob@example.com',
  },
  projectPermissions: {
    filename: 'permissions.csv',
    content: 'project_path,user_id\nteam/a,1\nteam/b,2',
  },
}
const group = {
  host: 'gitlab.example.com',
  group: { id: 7, path: 'team', includeSubgroups: false },
  projects: [
    { id: 11, path: 'team/a' },
    { id: 12, path: 'team/b' },
  ],
}

describe('GitLab permission snapshot boundaries', () => {
  it('rejects grants outside the discovered group without creating a partial snapshot', () => {
    expect(() =>
      prepareGitLabPermissions(
        {
          ...files,
          projectPermissions: {
            filename: 'permissions.csv',
            content: 'project_path,user_id\nteam/a,1\nother/private,2',
          },
        },
        group,
        null,
        false
      )
    ).toThrow('outside')
  })
  it('does not transfer grants when a project path is reused', () => {
    const initial = prepareGitLabPermissions(files, group, null, false)
    expect(() =>
      prepareGitLabPermissions(
        { ...files, expectedRevision: 1 },
        {
          ...group,
          projects: [
            { id: 99, path: 'team/a' },
            { id: 12, path: 'team/b' },
          ],
        },
        initial.snapshot,
        true
      )
    ).toThrow('identity')
  })

  it('creates a CSV source without files that grants nobody until its first import', () => {
    const prepared = prepareGitLabPermissions({ mode: 'csv' }, group, null, false)
    expect(prepared.groups).toEqual([
      { groupKey: 'project:11', subjects: [] },
      { groupKey: 'project:12', subjects: [] },
    ])
    const { metadata } = gitLabPermissionData(prepared)
    expect(readGitLabPermissionMetadata(metadata)).toMatchObject({
      mode: 'csv',
      userMapping: null,
      projectPermissions: null,
    })
    const update = prepareGitLabPermissions(
      { mode: 'csv', expectedRevision: 1 },
      group,
      prepared.snapshot,
      true
    )
    expect(update.groups.flatMap((entry) => entry.subjects)).toEqual([])
  })
  it('refuses a new CSV source with only one of the two files', () => {
    for (const file of [
      { userMapping: files.userMapping },
      { projectPermissions: files.projectPermissions },
    ])
      expect(() => prepareGitLabPermissions({ mode: 'csv', ...file }, group, null, false)).toThrow(
        'Attach both CSV files, or neither'
      )
  })
  it('still requires both files when an existing or legacy administrator source switches to CSV', () => {
    const existing = prepareGitLabPermissions({ mode: 'administrator' }, group, null, false)
    expect(() =>
      prepareGitLabPermissions({ mode: 'csv', expectedRevision: 1 }, group, existing.snapshot, true)
    ).toThrow('requires both CSV files')
    expect(() =>
      prepareGitLabPermissions({ mode: 'csv', expectedRevision: 0 }, group, null, true)
    ).toThrow('requires both CSV files')
  })
})
