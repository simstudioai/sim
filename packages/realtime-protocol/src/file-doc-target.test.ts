import { describe, expect, it } from 'vitest'
import {
  fileDocAdmissionRoom,
  fileDocRoom,
  fileDocTargetFromRoom,
  parseFileDocTarget,
} from './file-doc-target'
import { parseRoomName, roomName } from './rooms'

const meeting = { entityType: 'meeting', entityId: 'm-1' }

describe('parseFileDocTarget', () => {
  it.each([
    ['a document a meeting does not have', { fileId: 'transcript', owner: meeting }],
    ['a part spelled otherwise', { fileId: 'Notes', owner: meeting }],
    ['a part reached through a path', { fileId: 'notes/summary', owner: meeting }],
    [
      'a meeting reached through a path',
      { fileId: 'notes', owner: { ...meeting, entityId: 'm/1' } },
    ],
    ['no meeting', { fileId: 'notes', owner: { ...meeting, entityId: '' } }],
    ['a meeting that is also a Project', { fileId: 'notes', owner: meeting, projectId: 'm-1' }],
    [
      'an owner that is only inherited',
      { fileId: 'notes', owner: { ...meeting, entityType: 'toString' } },
    ],
  ])('refuses %s rather than reading it as a file', (_, target) => {
    expect(parseFileDocTarget(target)).toBeNull()
  })
})

/** Deployed relays and browsers hold these names, and the live documents in Redis are kept by them. */
describe('document addresses', () => {
  it.each([
    [{ fileId: 'f' }, 'workspace-file-doc:f', 'file-doc-admission:f'],
    [
      { fileId: 'f', owner: { entityType: 'workspace', entityId: 'w' } },
      'workspace-file-doc:f',
      'file-doc-admission:f',
    ],
    [
      { fileId: 'f', owner: { entityType: 'project', entityId: 'p' } },
      'project-file-doc:p/f',
      'file-doc-admission:p/f',
    ],
    [
      { fileId: 'notes', owner: meeting },
      'meeting-doc:m-1/notes',
      'file-doc-admission:meeting/m-1/notes',
    ],
  ])('names %j the same for good', (input, room, admission) => {
    const target = parseFileDocTarget(input)
    if (!target) throw new Error('Not a target')
    expect(roomName(fileDocRoom(target))).toBe(room)
    expect(fileDocAdmissionRoom(target)).toBe(admission)
  })

  it('finds no document in a meeting room that names none', () => {
    for (const name of ['meeting-doc:m-1', 'meeting-doc:m-1/transcript', 'meeting-doc:/notes']) {
      const room = parseRoomName(name)
      expect(room && fileDocTargetFromRoom(room)).toBeNull()
    }
  })
})
