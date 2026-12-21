/**
 * What Zoom, Google Meet and Microsoft Teams show of a call, read from a snapshot of the call's
 * window or tab in the macOS accessibility tree. Every rule here matches English UI text; in any
 * other language a snapshot shows nothing, rather than something wrong.
 */
import { isRecordLike } from '@sim/utils/object'

/** One element of the accessibility tree, as `meeting-speakers.node` reads it. */
interface AxNode {
  role: string
  subrole?: string
  roleDescription?: string
  title?: string
  description?: string
  value?: string
  identifier?: string
  children?: AxNode[]
}

export type CallSurface = 'zoom' | 'meet' | 'teams'

/** Where a call in one of these apps is read from. */
export interface CallTarget {
  surface: CallSurface
  /** The apps to read, by bundle id. */
  bundleIds: string[]
  /** For a call in a web page, the hosts its tab may be on. */
  hosts: string[]
}

/** What one look at the call showed. */
export interface CallView {
  /** Whoever the app shows speaking now, the owner aside; null when it shows no such thing. */
  speaking: string[] | null
  /**
   * In a call of two, everyone in it the app does not mark as the owner: the other person, or both
   * when it marks neither. Null in a larger call, or when the participant list is not open.
   */
  pair: string[] | null
}

const MEET_HOSTS = ['meet.google.com']
const TEAMS_HOSTS = ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft']

/** The browsers a Meet call can be read in, by the name the call watcher gives each app. */
const BROWSERS: Readonly<Record<string, string>> = {
  'Google Chrome': 'com.google.Chrome',
  'Microsoft Edge': 'com.microsoft.edgemac',
  Brave: 'com.brave.Browser',
  Arc: 'company.thebrowser.Browser',
  Dia: 'company.thebrowser.dia',
  Opera: 'com.operasoftware.Opera',
  Vivaldi: 'com.vivaldi.Vivaldi',
  Safari: 'com.apple.Safari',
}

/** Where to read each of these apps' calls, Zoom first, as it shows who is speaking. */
export function callTargets(apps: readonly string[]): CallTarget[] {
  const targets: CallTarget[] = []
  if (apps.includes('Zoom'))
    targets.push({ surface: 'zoom', bundleIds: ['us.zoom.xos'], hosts: [] })
  if (apps.includes('Microsoft Teams')) {
    targets.push({ surface: 'teams', bundleIds: ['com.microsoft.teams2'], hosts: TEAMS_HOSTS })
  }
  const browsers = apps.flatMap((app) => (BROWSERS[app] ? [BROWSERS[app]] : []))
  if (browsers.length > 0) targets.push({ surface: 'meet', bundleIds: browsers, hosts: MEET_HOSTS })
  return targets
}

/** What a snapshot of the call's window or tab shows. */
export function readCallView(surface: CallSurface, root: AxNode): CallView {
  switch (surface) {
    case 'zoom':
      return readZoom(root)
    case 'meet':
      return {
        speaking: null,
        pair: hasLabel(root, 'Leave call') ? pairOf(meetPeople(root), true) : null,
      }
    case 'teams':
      return {
        speaking: null,
        pair: hasLabel(root, 'Meeting controls') ? pairOf(teamsPeople(root), false) : null,
      }
  }
}

/** Someone in a call's participant list, and whether the app marks them as the owner. */
interface Participant {
  name: string
  isOwner: boolean
}

/**
 * {@link CallView.pair} from a participant list. Where the app marks the owner's own row, an
 * unmarked list is one it was read in another language, so it names nobody.
 */
function pairOf(people: Participant[] | null, marksOwner: boolean): string[] | null {
  if (people?.length !== 2 || people.some(({ name }) => !name)) return null
  if (marksOwner && people.filter(({ isOwner }) => isOwner).length !== 1) return null
  const others = people.filter(({ isOwner }) => !isOwner).map(({ name }) => name)
  if (others.length === 0 || (others.length === 2 && others[0] === others[1])) return null
  return others
}

const ZOOM_AUDIO = [
  { suffix: ', Computer audio muted', muted: true },
  { suffix: ', Computer audio unmuted', muted: false },
  { suffix: ', Telephone muted', muted: true },
  { suffix: ', Telephone unmuted', muted: false },
  { suffix: ', No audio connected', muted: null },
] as const
const ZOOM_VIDEO = [', Video on', ', Video off'] as const
const ZOOM_ACTIVE = ', active speaker'
/** What Zoom adds to the names of people in its participant list, the owner's own last. */
const ZOOM_ROLE = / \((Host, me|Co-host, me|me|Host|Co-host|Guest)\)$/

interface ZoomTile {
  name: string
  active: boolean
  muted: boolean | null
}

/**
 * Zoom's video tiles describe themselves as `"<name>, <audio>, <video>[, active speaker]"`. A name
 * can hold commas, so only those known endings are taken off it.
 */
function parseZoomTile(description: string): ZoomTile | null {
  let rest = description
  const active = rest.endsWith(ZOOM_ACTIVE)
  if (active) rest = rest.slice(0, -ZOOM_ACTIVE.length)
  const video = ZOOM_VIDEO.find((suffix) => rest.endsWith(suffix))
  if (!video) return null
  rest = rest.slice(0, -video.length)
  const audio = ZOOM_AUDIO.find(({ suffix }) => rest.endsWith(suffix))
  if (!audio) return null
  const name = rest.slice(0, -audio.suffix.length).trim()
  return name ? { name, active, muted: audio.muted } : null
}

function readZoom(root: AxNode): CallView {
  const tiles = findAll(
    root,
    (node) => node.role === 'AXTabGroup' && node.roleDescription === 'Video render'
  ).flatMap((node) => {
    const tile = node.description ? parseZoomTile(node.description) : null
    return tile ? [tile] : []
  })
  const listed = zoomParticipants(root)
  const owner = listed?.find(({ isOwner }) => isOwner)?.name ?? null
  const pair = pairOf(listed, true)
  if (tiles.length === 0) return { speaking: null, pair }
  // Shown speaking only while unmuted: a muted tile can keep the mark it had.
  const speaking = tiles.filter(({ active, muted }) => active && muted === false)
  // Two tiles under one name could be either person.
  const doubled = speaking.some(({ name }) => tiles.filter((tile) => tile.name === name).length > 1)
  if (doubled) return { speaking: null, pair }
  return {
    speaking: [...new Set(speaking.map(({ name }) => name))].filter((name) => name !== owner),
    pair,
  }
}

function zoomParticipants(root: AxNode): Participant[] | null {
  const list = findAll(
    root,
    (node) => node.role === 'AXOutline' && labelOf(node) === 'Participants list'
  )
  if (list.length !== 1) return null
  const people: Participant[] = []
  for (const row of findAll(list[0], (node) => node.role === 'AXRow')) {
    const texts = findAll(row, (node) => node.role === 'AXStaticText')
    const label = texts.length === 1 ? labelOf(texts[0]) : undefined
    if (!label) return null
    const role = label.match(ZOOM_ROLE)?.[1]
    const name = role ? label.slice(0, -` (${role})`.length).trim() : label
    if (!name) return null
    people.push({ name, isOwner: role?.endsWith('me') ?? false })
  }
  return people
}

/** Meet's open People panel: a list of the call's people, the owner's row marked "(You)". */
function meetPeople(root: AxNode): Participant[] | null {
  const lists = findAll(root, (node) => node.role === 'AXList' && labelOf(node) === 'Participants')
  if (lists.length !== 1) return null
  return (lists[0].children ?? [])
    .filter((node) => node.role === 'AXGroup')
    .map((row) => {
      const texts = findAll(row, (node) => node.role === 'AXStaticText').map(labelOf)
      const isOwner = texts.some((text) => text === '(You)' || text?.endsWith(' (You)'))
      const label = labelOf(row) ?? texts.find((text) => text && text !== '(You)')
      return { name: label?.replace(/ \(You\)$/, '').trim() ?? '', isOwner }
    })
}

/**
 * Teams' open People panel: an outline of the call's people, one row each, the row's text
 * beginning with the person's name. Teams marks nobody as the owner.
 */
function teamsPeople(root: AxNode): Participant[] | null {
  const outlines = findAll(
    root,
    (node) => node.role === 'AXOutline' && labelOf(node) === 'Attendees'
  )
  if (outlines.length !== 1) return null
  return findAll(outlines[0], (node) => node.role === 'AXRow').map((row) => {
    const texts = findAll(row, (node) => node.role === 'AXStaticText')
    return { name: texts.length === 1 ? (labelOf(texts[0]) ?? '') : '', isOwner: false }
  })
}

function labelOf(node: AxNode): string | undefined {
  return node.title ?? node.description ?? node.value
}

function hasLabel(root: AxNode, label: string): boolean {
  return findAll(root, (node) => labelOf(node) === label).length > 0
}

/** Every node under the root that matches, the root included, in tree order. */
function findAll(root: AxNode, matches: (node: AxNode) => boolean): AxNode[] {
  const found: AxNode[] = []
  const stack = [root]
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) break
    if (matches(node)) found.push(node)
    const children = node.children ?? []
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i])
  }
  return found
}

/** A snapshot as the native reader returned it, or null for anything that is not one. */
export function parseAxNode(value: unknown, depth = 0): AxNode | null {
  if (depth > 64 || !isRecordLike(value) || typeof value.role !== 'string') return null
  const text = (key: keyof AxNode) => {
    const field = value[key]
    return typeof field === 'string' ? field : undefined
  }
  const children = Array.isArray(value.children)
    ? value.children.flatMap((child) => {
        const node = parseAxNode(child, depth + 1)
        return node ? [node] : []
      })
    : undefined
  return {
    role: value.role,
    subrole: text('subrole'),
    roleDescription: text('roleDescription'),
    title: text('title'),
    description: text('description'),
    value: text('value'),
    identifier: text('identifier'),
    ...(children ? { children } : {}),
  }
}
