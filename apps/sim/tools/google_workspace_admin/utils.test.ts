import { describe, expect, it } from 'vitest'
import { buildUserProfileFields } from '@/tools/google_workspace_admin/utils'

/**
 * Google replaces a whole list on update, so the fields sent for a manager, department, or job
 * title must carry every entry the user already has. These cases lose data if they regress.
 */
describe('buildUserProfileFields on an existing user', () => {
  const existing = {
    relations: [
      { type: 'assistant', value: 'helper@example.com' },
      { type: 'manager', value: 'old.boss@example.com' },
      { type: 'custom', customType: 'mentor', value: 'mentor@example.com' },
    ],
    organizations: [
      { primary: false, name: 'Side Project', title: 'Advisor' },
      {
        primary: true,
        department: 'Sales',
        title: 'Rep',
        costCenter: 'CC-42',
        location: 'NYC',
      },
    ],
  }

  it('replaces only the manager relation and keeps the others in place', () => {
    const fields = buildUserProfileFields({ managerEmail: 'new.boss@example.com' }, existing)
    expect(fields.relations).toEqual([
      { type: 'assistant', value: 'helper@example.com' },
      { type: 'manager', value: 'new.boss@example.com' },
      { type: 'custom', customType: 'mentor', value: 'mentor@example.com' },
    ])
    expect(fields).not.toHaveProperty('organizations')
  })

  it('adds a manager relation beside the existing ones when there is none', () => {
    const fields = buildUserProfileFields(
      { managerEmail: 'boss@example.com' },
      { relations: [{ type: 'assistant', value: 'helper@example.com' }] }
    )
    expect(fields.relations).toEqual([
      { type: 'assistant', value: 'helper@example.com' },
      { type: 'manager', value: 'boss@example.com' },
    ])
  })

  it('changes only the department of the primary organization and keeps its other fields', () => {
    const fields = buildUserProfileFields({ department: 'Engineering' }, existing)
    expect(fields.organizations).toEqual([
      { primary: false, name: 'Side Project', title: 'Advisor' },
      {
        primary: true,
        department: 'Engineering',
        title: 'Rep',
        costCenter: 'CC-42',
        location: 'NYC',
      },
    ])
    expect(fields).not.toHaveProperty('relations')
  })

  it('adds a primary organization when the user has none, keeping the others', () => {
    const fields = buildUserProfileFields(
      { jobTitle: 'CTO' },
      { organizations: [{ primary: false, name: 'Side Project' }] }
    )
    expect(fields.organizations).toEqual([
      { primary: false, name: 'Side Project' },
      { primary: true, title: 'CTO' },
    ])
  })
})
