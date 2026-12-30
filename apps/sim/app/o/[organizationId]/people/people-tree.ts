import type { PeopleGraph } from '@/lib/api/contracts/people'

type GraphPerson = PeopleGraph['people'][number]

/** Who reports to whom, as the chart draws it. */
export interface PeopleTree {
  /** The manager each person is drawn under, or -1 at the top. */
  parent: Int32Array
  /** Everyone at or under each person. */
  size: Int32Array
  /** People top-down: each manager before their reports, each team in the graph's order. */
  order: Int32Array
  /** The people at the top (no manager drawn), in `order`. */
  tops: Int32Array
  /** Person i's reports run from `reports[reportStart[i]]` to just before `reports[reportStart[i + 1]]`. */
  reportStart: Int32Array
  reports: Int32Array
  indexOf: ReadonlyMap<string, number>
}

/**
 * The reporting tree. A reporting loop is cut where it closes, so its people still appear at the top.
 * Iterative throughout, so a reporting chain of any depth builds.
 */
export function buildPeopleTree(people: readonly GraphPerson[]): PeopleTree {
  const count = people.length
  const indexOf = new Map<string, number>()
  people.forEach((person, index) => indexOf.set(person.memberId, index))

  const parent = new Int32Array(count).fill(-1)
  people.forEach((person, index) => {
    const manager = person.managerId ? indexOf.get(person.managerId) : undefined
    if (manager !== undefined && manager !== index) parent[index] = manager
  })

  // Reports in the graph's own order (each level by name), bucketed as offsets into one array:
  // bucket 0 holds the people at the top and bucket i + 1 person i's reports.
  const bucketStart = new Int32Array(count + 2)
  for (let index = 0; index < count; index++) bucketStart[parent[index] + 2]++
  for (let bucket = 1; bucket < bucketStart.length; bucket++)
    bucketStart[bucket] += bucketStart[bucket - 1]
  const bucketed = new Int32Array(count)
  const cursor = bucketStart.slice(0, count + 1)
  for (let index = 0; index < count; index++) bucketed[cursor[parent[index] + 1]++] = index
  const listed = (node: number) => bucketed.subarray(bucketStart[node + 1], bucketStart[node + 2])

  const order = new Int32Array(count)
  const visited = new Uint8Array(count)
  let placed = 0
  const visit = (top: number) => {
    let head = placed
    order[placed++] = top
    visited[top] = 1
    while (head < placed) {
      const node = order[head++]
      for (const child of listed(node)) {
        if (visited[child] || parent[child] !== node) continue
        visited[child] = 1
        order[placed++] = child
      }
    }
  }
  for (const top of listed(-1)) visit(top)
  // Whoever is left reports in a loop: walk up until the walk repeats, and cut the loop there.
  const walked = new Int32Array(count).fill(-1)
  for (let index = 0; index < count; index++) {
    if (visited[index]) continue
    let node = index
    while (parent[node] !== -1 && !visited[parent[node]] && walked[node] !== index) {
      walked[node] = index
      node = parent[node]
    }
    parent[node] = -1
    visit(node)
  }

  const size = new Int32Array(count).fill(1)
  for (let at = count - 1; at >= 0; at--) {
    const node = order[at]
    if (parent[node] !== -1) size[parent[node]] += size[node]
  }
  const reportStart = new Int32Array(count + 1)
  for (let index = 0; index < count; index++)
    if (parent[index] !== -1) reportStart[parent[index] + 1]++
  for (let index = 1; index <= count; index++) reportStart[index] += reportStart[index - 1]
  const reports = new Int32Array(reportStart[count])
  const filled = reportStart.slice(0, count)
  for (const node of order) if (parent[node] !== -1) reports[filled[parent[node]]++] = node
  const tops = order.filter((node) => parent[node] === -1)
  return { parent, size, order, tops, reportStart, reports, indexOf }
}

/** Someone's direct reports, in the chart's order. */
export function reportsOf(tree: PeopleTree, node: number): Int32Array {
  return tree.reports.subarray(tree.reportStart[node], tree.reportStart[node + 1])
}

/** The chart's measures, in pixels at full size. */
export interface PeopleChartGeometry {
  /** From one lead's centre to the next, where a team spreads out side by side. */
  column: number
  /** From a lead's centre down to the first row of their reports. */
  level: number
  /** From one row of a list to the next. */
  row: number
  /** How far a list sets each report in from their manager. */
  indent: number
  /** An avatar's width. */
  mark: number
  /** A list row's reach past its avatar's centre: the avatar's far half, a gap and a name. */
  rowReach: number
  /** Between two teams side by side. */
  gap: number
}

export interface PeopleChartLayout {
  /** Each person's avatar centre, indexed as the graph lists them; NaN for someone in a folded team. */
  x: Float64Array
  y: Float64Array
  /** How many people a lead's folded team holds; 0 for anyone whose reports show. */
  folded: Int32Array
  /** 1 for someone drawn as a list row, name beside the avatar; 0 for a lead whose team spreads out under them. */
  listed: Uint8Array
  /** Each person's line up to their manager: four points, as eight numbers; NaN for anyone at the top. */
  lines: Float64Array
  /**
   * Where the "No manager" caption starts, a row above the list of people at the top who lead no
   * one; null when there is no such list, or no one else to tell it apart from.
   */
  unmanaged: { x: number; y: number } | null
  bounds: { minX: number; minY: number; maxX: number; maxY: number }
}

/** The smallest team a chart lists rather than spreads, whatever the organization's size. */
const LIST_MIN = 12

/**
 * Lays the organization out top-down. A team too large to list spreads out under its lead: their
 * reports' teams side by side on one line from the lead, and their reports who lead no one stacked
 * as one list. A smaller team hangs under its lead as an indented list, each report set in under
 * their manager. The cut-off grows with the square root of the organization, so its top levels
 * spread and its departments hang as lists. The top opens a whole level at a time while the chart
 * stays within `reach` across, and a large team below that opens only on the way to someone in
 * `opened`; any other folds into its lead, so a chart of thousands stays a few screens across.
 * People at the top who lead no one stack as one list at the end, under a "No manager" caption.
 */
export function layoutPeopleChart(
  tree: PeopleTree,
  geometry: PeopleChartGeometry,
  opened: ReadonlySet<number>,
  reach: number
): PeopleChartLayout {
  const { parent, size, order } = tree
  const { column, level, row, indent, mark, rowReach, gap } = geometry
  const count = parent.length
  const spreads = Math.max(LIST_MIN, Math.round(3 * Math.sqrt(count)))
  const spread = (node: number) => size[node] > spreads
  const isOpen = new Uint8Array(count)
  const open = (node: number) => isOpen[node] === 1

  // How many levels each person leads down, which sets how far a list reaches to the right.
  const depth = new Int32Array(count)
  for (let at = count - 1; at >= 0; at--) {
    const node = order[at]
    const lead = parent[node]
    if (lead !== -1) depth[lead] = Math.max(depth[lead], depth[node] + 1)
  }

  // Each spread team's reach left and right of its lead, its teams' places from the lead, and where
  // its stack of reports who lead no one hangs.
  const low = new Float64Array(count)
  const high = new Float64Array(count)
  const offset = new Float64Array(count)
  const stackAt = new Float64Array(count)
  const extent = (node: number): [number, number] =>
    !spread(node)
      ? [-mark / 2, depth[node] * indent + rowReach]
      : open(node)
        ? [low[node], high[node]]
        : [-column / 2, column / 2]

  /** Lays blocks side by side and centres them under one point; returns each block's place and the reach. */
  const sideBySide = (blocks: readonly [number, number][], halfWidth: number) => {
    const places: number[] = []
    let at = 0
    blocks.forEach(([blockLow, blockHigh], slot) => {
      at = slot ? at + gap - blockLow : -blockLow
      places.push(at)
      at += blockHigh
    })
    const middle = places.length ? (places[0] + places[places.length - 1]) / 2 : 0
    return {
      places: places.map((place) => place - middle),
      low: Math.min(-halfWidth, -middle),
      high: Math.max(halfWidth, at - middle),
    }
  }

  // The top: teams largest first, then everyone who leads no one as one list.
  const tops = Array.from(tree.tops)
  const topTeams = tops.filter((node) => size[node] > 1).sort((a, b) => size[b] - size[a])
  const loners = tops.filter((node) => size[node] === 1)

  /** Sizes every open team from the bottom up, then sets the top's teams side by side. */
  const arrange = () => {
    for (let at = count - 1; at >= 0; at--) {
      const node = order[at]
      if (!spread(node) || !open(node)) continue
      const teams: number[] = []
      let stacked = false
      for (const child of reportsOf(tree, node)) {
        if (size[child] > 1) teams.push(child)
        else stacked = true
      }
      const blocks = teams.map(extent)
      if (stacked) blocks.unshift([-mark / 2, rowReach])
      const laid = sideBySide(blocks, column / 2)
      low[node] = laid.low
      high[node] = laid.high
      if (stacked) stackAt[node] = laid.places.shift() ?? 0
      teams.forEach((child, slot) => {
        offset[child] = laid.places[slot]
      })
    }
    const topBlocks = topTeams.map(extent)
    if (loners.length) topBlocks.push([-mark / 2, rowReach])
    return sideBySide(topBlocks, 0)
  }

  // The top always opens; each level under it opens whole while the chart stays within reach, so
  // the levels that fit read the same whoever is picked. Then the way to each opened person opens.
  let opening = topTeams.filter(spread)
  for (const node of opening) isOpen[node] = 1
  for (;;) {
    const next = opening.flatMap((node) => Array.from(reportsOf(tree, node)).filter(spread))
    if (!next.length) break
    for (const node of next) isOpen[node] = 1
    const tried = arrange()
    if (tried.high - tried.low > reach) {
      for (const node of next) isOpen[node] = 0
      break
    }
    opening = next
  }
  for (const start of opened)
    for (let node = start; node !== -1 && !isOpen[node]; node = parent[node]) isOpen[node] = 1
  const top = arrange()

  const x = new Float64Array(count).fill(Number.NaN)
  const y = new Float64Array(count).fill(Number.NaN)
  const listed = new Uint8Array(count)
  const folded = new Int32Array(count)
  /** Lays a list from its first row down, each report set in under their manager. */
  const list = (head: number, headX: number, headY: number) => {
    const stack = [head]
    const setIn = [0]
    let rowAt = 0
    while (stack.length) {
      const node = stack.pop() ?? head
      const inset = setIn.pop() ?? 0
      x[node] = headX + inset * indent
      y[node] = headY + rowAt++ * row
      listed[node] = 1
      const reports = reportsOf(tree, node)
      for (let slot = reports.length - 1; slot >= 0; slot--) {
        stack.push(reports[slot])
        setIn.push(inset + 1)
      }
    }
  }
  topTeams.forEach((node, slot) => {
    x[node] = top.places[slot]
    y[node] = 0
    if (!spread(node)) list(node, x[node], 0)
  })
  // Beside teams, the list sits a row down, under its caption on the leads' line.
  const unmanaged =
    loners.length && topTeams.length ? { x: top.places[topTeams.length] - mark / 2, y: 0 } : null
  loners.forEach((node, slot) => {
    x[node] = top.places[topTeams.length]
    y[node] = (unmanaged ? slot + 1 : slot) * row
    listed[node] = 1
  })
  for (const node of order) {
    if (!spread(node) || Number.isNaN(x[node])) continue
    if (!open(node)) {
      folded[node] = size[node] - 1
      continue
    }
    let stacked = 0
    for (const child of reportsOf(tree, node)) {
      if (size[child] > 1) {
        x[child] = x[node] + offset[child]
        y[child] = y[node] + level
        if (!spread(child)) list(child, x[child], y[child])
      } else {
        x[child] = x[node] + stackAt[node]
        y[child] = y[node] + level + stacked++ * row
        listed[child] = 1
      }
    }
  }

  // A spread lead's line drops to a rail halfway down and runs along it to each report; a list's
  // line runs down its manager's side and steps in to each report.
  const lines = new Float64Array(count * 8).fill(Number.NaN)
  for (let node = 0; node < count; node++) {
    const lead = parent[node]
    if (lead === -1 || Number.isNaN(x[node])) continue
    const rail = listed[lead] ? y[node] : y[lead] + level / 2
    lines.set([x[lead], y[lead], x[lead], rail, x[node], rail, x[node], y[node]], node * 8)
  }

  const bounds = count
    ? {
        minX: Number.POSITIVE_INFINITY,
        minY: Number.POSITIVE_INFINITY,
        maxX: Number.NEGATIVE_INFINITY,
        maxY: Number.NEGATIVE_INFINITY,
      }
    : { minX: 0, minY: 0, maxX: 0, maxY: 0 }
  for (let node = 0; node < count; node++) {
    if (Number.isNaN(x[node])) continue
    bounds.minX = Math.min(bounds.minX, x[node] - (listed[node] ? mark / 2 : column / 2))
    bounds.maxX = Math.max(bounds.maxX, x[node] + (listed[node] ? rowReach : column / 2))
    bounds.minY = Math.min(bounds.minY, y[node] - mark / 2)
    bounds.maxY = Math.max(bounds.maxY, y[node] + mark / 2)
  }
  return { x, y, folded, listed, lines, unmanaged, bounds }
}

/** A graph's lowercased search text and names, for `searchPeople`. Build it once per graph. */
interface PeopleSearchIndex {
  texts: string[]
  names: string[]
}

export function buildPeopleSearchIndex(people: readonly GraphPerson[]): PeopleSearchIndex {
  return {
    texts: people.map((person) =>
      `${person.name} ${person.email} ${person.title ?? ''} ${person.department ?? ''} ${person.location ?? ''}`.toLowerCase()
    ),
    names: people.map((person) => person.name.toLowerCase()),
  }
}

/**
 * Everyone whose name, email, title, department or location holds every word of the query, best
 * first: a name that starts with it, then a name with a word that does, then any other match, each
 * in the graph's order.
 */
export function searchPeople(searchIndex: PeopleSearchIndex, query: string): number[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return []
  const whole = terms.join(' ')
  const { texts, names } = searchIndex
  const ranked: [number, number][] = []
  texts.forEach((text, index) => {
    if (!terms.every((term) => text.includes(term))) return
    const name = names[index]
    const rank = name.startsWith(whole)
      ? 0
      : name.split(/\s+/).some((word) => word.startsWith(terms[0]))
        ? 1
        : 2
    ranked.push([rank, index])
  })
  return ranked.sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, index]) => index)
}

/** A direction an arrow key steps through the chart. */
export type PeopleChartStep = 'up' | 'down' | 'left' | 'right'

/**
 * Who a step from `node` lands on, by where people are drawn, or -1 for no one. Up and down move
 * through the rows of a list, and past its first row up to the manager; from a lead whose team
 * spreads out, up goes to their manager and down to the report drawn nearest below. Left and right
 * move, wrapping, between the teams and the list drawn side by side under the same manager, landing
 * on each one's top row.
 */
export function stepPeopleChart(
  tree: PeopleTree,
  layout: PeopleChartLayout,
  node: number,
  step: PeopleChartStep
): number {
  const { parent, size } = tree
  const { x, y, listed } = layout
  const drawn = (person: number) => !Number.isNaN(x[person])
  const byRow = (a: number, b: number) => y[a] - y[b]

  // The first row of the list `node` is drawn in: a list hangs whole under its first row, and the
  // reports who lead no one stack as one list beside their manager's teams.
  let head = node
  while (listed[head] && parent[head] !== -1 && listed[parent[head]]) head = parent[head]
  const siblings = Array.from(parent[head] === -1 ? tree.tops : reportsOf(tree, parent[head]))

  if (step === 'up' || step === 'down') {
    let rows = [node]
    if (listed[node] && size[head] > 1) {
      rows = []
      for (const stack = [head]; stack.length;) {
        const person = stack.pop() ?? head
        rows.push(person)
        stack.push(...reportsOf(tree, person))
      }
    } else if (listed[node]) {
      rows = siblings.filter((person) => listed[person] && size[person] === 1)
    }
    rows.sort(byRow)
    const at = rows.indexOf(node)
    if (step === 'up') return at > 0 ? rows[at - 1] : parent[node]
    if (at < rows.length - 1) return rows[at + 1]
    if (listed[node]) return -1
    const fromNode = (person: number) => Math.abs(x[person] - x[node])
    const below = Array.from(reportsOf(tree, node))
      .filter(drawn)
      .sort((a, b) => fromNode(a) - fromNode(b) || byRow(a, b))
    return below[0] ?? -1
  }

  // One person per column side by side, the top row of each.
  const columns = siblings
    .filter(drawn)
    .sort((a, b) => x[a] - x[b] || byRow(a, b))
    .filter((person, slot, all) => slot === 0 || x[person] !== x[all[slot - 1]])
  if (columns.length < 2) return -1
  const at = columns.findIndex((person) => x[person] === x[head])
  return columns[(at + (step === 'right' ? 1 : columns.length - 1)) % columns.length]
}
