import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  type CallSurface,
  callTargets,
  parseAxNode,
  readCallView,
} from '@/main/meetings/speaker-apps'

/** A snapshot from `fixtures/ax`, each synthesized from published readers of these apps. */
function snapshot(name: string) {
  const { root } = JSON.parse(
    readFileSync(join(__dirname, 'fixtures', 'ax', `${name}.json`), 'utf8')
  )
  const node = parseAxNode(root)
  if (!node) throw new Error(`${name} is not a snapshot`)
  return node
}
const view = (surface: CallSurface, name: string) => readCallView(surface, snapshot(name))

describe('Zoom', () => {
  it('shows who has the active-speaker mark, and nobody in a larger call as the pair', () => {
    expect(view('zoom', 'zoom-gallery')).toEqual({ speaking: ['Dana Kim'], pair: null })
  })

  it('leaves out the owner, whom its participant list marks, and names the other of two', () => {
    expect(view('zoom', 'zoom-one-on-one')).toEqual({ speaking: [], pair: ['Dana Kim'] })
  })

  it('keeps commas in names, and takes no muted or unconnected tile as speaking', () => {
    expect(view('zoom', 'zoom-muted-and-commas')).toEqual({ speaking: ['Smith, Alex'], pair: null })
  })

  it('shows nobody when two tiles share the name of the one speaking', () => {
    expect(view('zoom', 'zoom-duplicate-names').speaking).toBeNull()
  })

  it('shows nothing in another language rather than guess', () => {
    expect(view('zoom', 'zoom-german')).toEqual({ speaking: null, pair: null })
  })
})

describe('Google Meet', () => {
  it('names the other of two from the People panel, and never who is speaking', () => {
    expect(view('meet', 'meet-one-on-one')).toEqual({ speaking: null, pair: ['Dana Kim'] })
  })

  it('gives no pair for a larger call, or before the call is joined', () => {
    expect(view('meet', 'meet-three').pair).toBeNull()
    expect(view('meet', 'meet-lobby').pair).toBeNull()
  })
})

describe('Microsoft Teams', () => {
  it('gives both of two, as it marks neither as the owner', () => {
    expect(view('teams', 'teams-one-on-one')).toEqual({
      speaking: null,
      pair: ['Owen Lee', 'Dana Kim'],
    })
    expect(view('teams', 'teams-three').pair).toBeNull()
  })
})

describe('callTargets', () => {
  it('reads Zoom first, then Teams, then the browsers a Meet call may be in', () => {
    expect(callTargets(['Google Chrome', 'Slack', 'Zoom', 'Arc', 'Microsoft Teams'])).toEqual([
      { surface: 'zoom', bundleIds: ['us.zoom.xos'], hosts: [] },
      {
        surface: 'teams',
        bundleIds: ['com.microsoft.teams2', 'com.microsoft.teams'],
        hosts: ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'],
      },
      {
        surface: 'meet',
        bundleIds: ['com.google.Chrome', 'company.thebrowser.Browser'],
        hosts: ['meet.google.com'],
      },
    ])
    expect(callTargets(['Slack', 'FaceTime', 'Firefox'])).toEqual([])
  })
})

describe('parseAxNode', () => {
  it('refuses what is not a snapshot, and drops what is not text', () => {
    expect(parseAxNode(null)).toBeNull()
    expect(parseAxNode({ title: 'no role' })).toBeNull()
    expect(
      parseAxNode({ role: 'AXGroup', title: 7, children: [{ role: 'AXButton' }, 'stray'] })
    ).toEqual({ role: 'AXGroup', children: [{ role: 'AXButton' }] })
  })
})
