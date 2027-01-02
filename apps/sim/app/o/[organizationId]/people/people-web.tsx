'use client'

import {
  memo,
  type Ref,
  type RefCallback,
  type RefObject,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Avatar, cn, focusRingOutsetClass, OverflowText } from '@sim/emcn'
import { formatCount } from '@sim/utils/formatting'
import type { PeopleGraph } from '@/lib/api/contracts/people'
import {
  layoutPeopleChart,
  type PeopleChartGeometry,
  type PeopleChartLayout,
  type PeopleChartStep,
  type PeopleTree,
  reportsOf,
  stepPeopleChart,
} from '@/app/o/[organizationId]/people/people-tree'

type GraphPerson = PeopleGraph['people'][number]

/** The step each arrow key takes through the chart. */
const ARROW_STEPS = new Map<string, PeopleChartStep>([
  ['ArrowUp', 'up'],
  ['ArrowDown', 'down'],
  ['ArrowLeft', 'left'],
  ['ArrowRight', 'right'],
])

/** What a folded team's lead shows under their name. */
const headcount = (hidden: number) => `${formatCount(hidden)} people`

/** An avatar's width (`Avatar size='sm'`), and the person picked's larger one (`md`). */
const MARK = 24
const FOCUS_MARK = 32
/** Between an avatar and its name, and past the end of a name. */
const GAP_ICON = 8
/** Between a lead's avatar and the name under it. */
const GAP_ITEM = 2
/** A name's type (`text-caption`), and the person picked's (`text-sm`), with their line heights. */
const NAME_SIZE = 12
const FOCUS_NAME_SIZE = 14
const NAME_LEADING = 18
const FOCUS_NAME_LEADING = 20
/** The widest a lead's name, a row's name, and the person picked's row run. */
const WIDTH_SM = 104
const WIDTH_MD = 180
const WIDTH_LG = 304

const GEOMETRY: PeopleChartGeometry = {
  column: WIDTH_SM + GAP_ICON,
  level: WIDTH_MD,
  row: 36,
  indent: 30,
  mark: MARK,
  rowReach: MARK / 2 + GAP_ICON + WIDTH_MD,
  gap: 32,
}
/**
 * The chart runs on past what the page shows, so it fades out on all four sides. The band is
 * three times the 16px text overflow band: at 16px a name cut by the edge still reads as a hard
 * cut, since the chart's names and lines are larger than a clipped label's last letters.
 */
const CHART_FADE_X_CLASS =
  '[mask-image:linear-gradient(to_right,transparent,black_48px,black_calc(100%_-_48px),transparent)]'
/**
 * The top and bottom fade, on an element inside the side fade's: two nested single-layer masks
 * multiply, so the corners fade too, with no reliance on `mask-composite`.
 */
const CHART_FADE_Y_CLASS =
  '[mask-image:linear-gradient(to_bottom,transparent,black_48px,black_calc(100%_-_48px),transparent)]'
const MAX_ZOOM = 1.5
/** The camera can always zoom out at least this far; a chart too large to fit here can go further. */
const MIN_ZOOM = 0.04
/** The farthest out a focus frames its team: names still read and clear the line under their lead. */
const LEGIBLE_ZOOM = 0.75
/** From this zoom in, everyone in view is a person to choose; below it, the chart is dots. */
const PEOPLE_ZOOM = 0.55
/** The most people drawn as elements at once; past it, those farthest from the centre stay dots. */
const MAX_PEOPLE = 240
/** Reports drawn as people whatever the zoom, so a focus always reads. */
const MAX_NAMED = 60
/** The room kept around a framed team, for its names. */
const MARGIN = WIDTH_SM
/** The chart opens framed between the page's side margins, its top a block's gap down. */
const OPENING_SIDE = 48
const OPENING_TOP = 32
/** How long the camera takes to fly to someone; reduced motion jumps. */
const FLIGHT_MS = 400
/** How far a press moves before it pans rather than clicks. */
const DRAG_START = 4

/**
 * How wide the chart's opening may grow at full size and still read in a viewport this wide, in
 * whole columns, so a resize re-lays it only when another column would fit.
 */
const reachOf = (width: number) =>
  Math.max(0, Math.floor((width - 2 * OPENING_SIDE) / LEGIBLE_ZOOM / GEOMETRY.column)) *
  GEOMETRY.column

interface Camera {
  x: number
  y: number
  zoom: number
}

/** A rectangle in the viewport's own pixels. */
interface Area {
  left: number
  top: number
  right: number
  bottom: number
}

/** An element's place on the page, before any transform such as the details card's slide-in. */
function pageOffset(element: HTMLElement) {
  let left = 0
  let top = 0
  for (let node: Element | null = element; node instanceof HTMLElement; node = node.offsetParent) {
    left += node.offsetLeft
    top += node.offsetTop
  }
  return { left, top }
}

/**
 * Who is drawn as an element, as indexes into the `people` they were picked from: after a refetch
 * the indexes name nobody in the new list until the view draws again.
 */
interface ShownPeople {
  people: readonly GraphPerson[]
  indices: readonly number[]
}

interface WebState {
  people: readonly GraphPerson[]
  tree: PeopleTree
  layout: PeopleChartLayout
  focusIndex: number
  /** Where the chart rests with no one picked: someone to frame, or -1 for the opening. */
  homeIndex: number
  matches: readonly number[]
  matched: ReadonlySet<number>
  /** The match the search is on, or -1. */
  currentMatch: number
  /** The person picked and everyone above them; empty with no one picked. */
  path: ReadonlySet<number>
  /**
   * People named whatever the zoom: the picked person's manager and first reports, or with no one
   * picked, the top of the organization and its first reports.
   */
  anchors: readonly number[]
}

/**
 * The chart's drawing and camera, outside React: pointer, wheel and resize events move the camera
 * and redraw the canvas on the next frame, and only a change in who is drawn as an element
 * re-renders. `cover` is whatever floats over the chart, the details card, which the camera frames
 * people clear of.
 */
function createWebView(
  host: HTMLDivElement,
  surface: HTMLCanvasElement,
  /** The "No manager" caption over the list of people at the top who lead no one. */
  caption: HTMLElement,
  onShown: (shown: ShownPeople) => void,
  onResize: (width: number) => void,
  cover: () => HTMLElement | null
) {
  let state: WebState | null = null
  let camera: Camera = { x: 0, y: 0, zoom: 1 }
  /**
   * Who the camera frames (-1 for the opening) until the chart is panned or zoomed by hand, so a new
   * size or layout frames them again, mid-flight or after it.
   */
  let aim: { index: number; keepZoom: boolean } | null = null
  let frame: number | null = null
  let flight: number | null = null
  let shown: ShownPeople = { people: [], indices: [] }
  let walkTarget = -1
  let live = true
  const nodes = new Map<number, HTMLElement>()
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')

  // A name reserves the width its text takes in the font it renders in, so it hides only where it
  // would meet another; each person's is measured once, and again once the font has loaded. The
  // ruler's font is compared against the string last assigned, as its getter hands back a
  // normalized form that never matches.
  const ruler = document.createElement('canvas').getContext('2d')
  let rulerFont = ''
  let fontFamily: string | null = null
  let measured: { people: readonly GraphPerson[]; names: Float32Array } | null = null
  const headcountWidths = new Map<number, number>()
  void document.fonts.ready.then(() => {
    measured = null
    fontFamily = null
    headcountWidths.clear()
    if (live) schedule()
  })
  const ink = getComputedStyle(host)
  function textWidth(text: string, size: number) {
    if (!ruler) return Number.POSITIVE_INFINITY
    fontFamily ??= ink.getPropertyValue('--font-sans').trim() || 'sans-serif'
    const font = `400 ${size}px ${fontFamily}`
    if (rulerFont !== font) {
      ruler.font = font
      rulerFont = font
    }
    return ruler.measureText(text).width
  }
  function nameWidth(people: readonly GraphPerson[], index: number) {
    if (measured?.people !== people)
      measured = { people, names: new Float32Array(people.length).fill(Number.NaN) }
    const { names } = measured
    if (Number.isNaN(names[index])) names[index] = textWidth(people[index].name, NAME_SIZE)
    return names[index]
  }
  function headcountWidth(folded: number) {
    let width = headcountWidths.get(folded)
    if (width === undefined) {
      width = textWidth(headcount(folded), NAME_SIZE)
      headcountWidths.set(folded, width)
    }
    return width
  }

  function draw() {
    frame = null
    const context = surface.getContext('2d')
    if (!state || !context) return
    const { people, tree, layout, focusIndex, matches, matched, path, anchors } = state
    const { parent, reportStart, reports } = tree
    const { x, y, listed, lines } = layout
    const count = parent.length
    const width = host.clientWidth
    const height = host.clientHeight
    const ratio = window.devicePixelRatio || 1
    if (surface.width !== Math.round(width * ratio)) surface.width = Math.round(width * ratio)
    if (surface.height !== Math.round(height * ratio)) surface.height = Math.round(height * ratio)
    const color = (token: string) => ink.getPropertyValue(token).trim()
    // A row's name and title run on one line, a lead's stack under the avatar; either stops at
    // the measure its classes give it. Only the person picked shows their title.
    const labelWidth = (index: number, focused: boolean, row: boolean) => {
      const person = people[index]
      const parts = [focused ? textWidth(person.name, FOCUS_NAME_SIZE) : nameWidth(people, index)]
      if (focused && person.title) parts.push(textWidth(person.title, NAME_SIZE))
      if (layout.folded[index] > 0) parts.push(headcountWidth(layout.folded[index]))
      const across = row
        ? parts.reduce((sum, part) => sum + part, 0) + GAP_ICON * (parts.length - 1)
        : Math.max(...parts)
      const measure = row ? (focused ? WIDTH_LG : WIDTH_MD) : focused ? WIDTH_MD : WIDTH_SM
      return Math.min(measure, across)
    }

    const { zoom } = camera
    const left = camera.x - width / 2 / zoom
    const right = camera.x + width / 2 / zoom
    const top = camera.y - height / 2 / zoom
    const bottom = camera.y + height / 2 / zoom
    const inView = (index: number, margin: number) =>
      x[index] >= left - margin &&
      x[index] <= right + margin &&
      y[index] >= top - margin &&
      y[index] <= bottom + margin

    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, surface.width, surface.height)
    context.setTransform(
      ratio * zoom,
      0,
      0,
      ratio * zoom,
      ratio * (width / 2 - camera.x * zoom),
      ratio * (height / 2 - camera.y * zoom)
    )

    // A manager's reports share its trunk, the rail above them and a stacked column's drop,
    // so each is stroked once: a hairline darkens wherever two strokes overlap. A segment wholly
    // out of view is skipped.
    const segment = (fromX: number, fromY: number, toX: number, toY: number) => {
      if (
        Math.max(fromX, toX) < left ||
        Math.min(fromX, toX) > right ||
        Math.max(fromY, toY) < top ||
        Math.min(fromY, toY) > bottom
      )
        return
      context.moveTo(fromX, fromY)
      context.lineTo(toX, toY)
    }
    const rails = new Map<number, [number, number]>()
    const drops = new Map<number, [number, number]>()
    const strokeLines = (strokeStyle: string, include: (child: number) => boolean) => {
      context.strokeStyle = strokeStyle
      context.beginPath()
      for (let lead = 0; lead < count; lead++) {
        let trunkEnd = Number.NaN
        rails.clear()
        drops.clear()
        for (let report = reportStart[lead]; report < reportStart[lead + 1]; report++) {
          const child = reports[report]
          const at = child * 8
          if (Number.isNaN(lines[at]) || !include(child)) continue
          const rail = lines[at + 3]
          const childX = lines[at + 6]
          const childY = lines[at + 7]
          trunkEnd = Number.isNaN(trunkEnd) ? rail : Math.max(trunkEnd, rail)
          const span = rails.get(rail) ?? [x[lead], x[lead]]
          rails.set(rail, [Math.min(span[0], childX), Math.max(span[1], childX)])
          if (childY === rail) continue
          const drop = drops.get(childX) ?? [rail, rail]
          drops.set(childX, [Math.min(drop[0], rail), Math.max(drop[1], childY)])
        }
        if (Number.isNaN(trunkEnd)) continue
        segment(x[lead], y[lead], x[lead], trunkEnd)
        for (const [rail, [from, to]] of rails) segment(from, rail, to, rail)
        for (const [dropX, [from, to]] of drops) segment(dropX, from, dropX, to)
      }
      context.stroke()
    }
    const traced = (child: number) => path.has(child) || parent[child] === focusIndex
    context.lineWidth = 1 / zoom
    strokeLines(color('--border-control'), (child) => !traced(child))
    strokeLines(color('--text-icon'), traced)

    // Who is drawn as an element, placed as a map places its labels: the person picked and the
    // person walked to, then matches, then the anchors, then, zoomed in, everyone in view nearest
    // the centre first. Someone whose avatar would land on an avatar or a name already placed stays
    // a dot, and a name with no room stays quiet until its person is hovered or focused; a match
    // zoomed in enough to read is never either. A lead's name sits under their avatar; a list
    // row's beside it.
    const screenX = (index: number) => (x[index] - camera.x) * zoom + width / 2
    const screenY = (index: number) => (y[index] - camera.y) * zoom + height / 2
    const marks: number[] = []
    const labels: number[] = []
    const hits = (boxes: number[], left: number, top: number, right: number, bottom: number) => {
      for (let at = 0; at < boxes.length; at += 4)
        if (
          left < boxes[at + 2] &&
          right > boxes[at] &&
          top < boxes[at + 3] &&
          bottom > boxes[at + 1]
        )
          return true
      return false
    }
    const named = new Uint8Array(count)
    const quiet = new Uint8Array(count)
    const next: number[] = []
    const name = (index: number) => {
      if (index < 0 || named[index] || next.length >= MAX_PEOPLE) return
      const focused = index === focusIndex
      const row = listed[index] === 1
      const centerX = screenX(index)
      const centerY = screenY(index)
      const half = (focused && !row ? FOCUS_MARK : MARK) / 2
      const mark = [centerX - half, centerY - half, centerX + half, centerY + half] as const
      // A match close enough to read is always drawn, so a search never leaves its matches as dots.
      const kept = focused || index === walkTarget || (matched.has(index) && zoom >= PEOPLE_ZOOM)
      if (!kept && (hits(marks, ...mark) || hits(labels, ...mark))) return
      named[index] = 1
      next.push(index)
      marks.push(...mark)
      // Each label keeps an icon gap clear past its text, as the avatar keeps from its own name.
      const across = labelWidth(index, focused, row)
      let box: [number, number, number, number]
      if (row) {
        const start = centerX + half + GAP_ICON
        box = [
          start,
          centerY - FOCUS_NAME_LEADING / 2,
          start + across + GAP_ICON,
          centerY + FOCUS_NAME_LEADING / 2,
        ]
      } else {
        const reach = (across + GAP_ICON) / 2
        const labelTop = centerY + half + GAP_ITEM
        const labelHeight =
          (focused ? FOCUS_NAME_LEADING + NAME_LEADING : NAME_LEADING) +
          (layout.folded[index] ? GAP_ITEM + NAME_LEADING : 0)
        box = [centerX - reach, labelTop, centerX + reach, labelTop + labelHeight]
      }
      if (!kept && (hits(labels, ...box) || hits(marks, ...box))) quiet[index] = 1
      else labels.push(...box)
    }
    name(focusIndex)
    name(walkTarget)
    for (const index of matches) if (inView(index, MARGIN)) name(index)
    for (const index of anchors) if (inView(index, MARGIN)) name(index)
    if (zoom >= PEOPLE_ZOOM) {
      const distance = (index: number) => (x[index] - camera.x) ** 2 + (y[index] - camera.y) ** 2
      const near: number[] = []
      for (let index = 0; index < count; index++)
        if (!named[index] && inView(index, MARGIN)) near.push(index)
      near.sort((a, b) => distance(a) - distance(b))
      for (const index of near) name(index)
    }

    // A dot shrinks with the chart, to a hairline's width when a row is a few pixels.
    const radius = Math.max(1, Math.min(4, GEOMETRY.row * zoom * 0.12)) / zoom
    const dots = (fill: string, include: (index: number) => boolean) => {
      context.fillStyle = fill
      context.beginPath()
      for (let index = 0; index < count; index++) {
        if (named[index] || !include(index) || !inView(index, radius)) continue
        context.moveTo(x[index] + radius, y[index])
        context.arc(x[index], y[index], radius, 0, 2 * Math.PI)
      }
      context.fill()
    }
    dots(color('--text-muted-inverse'), (index) => !matched.has(index))
    if (matches.length) dots(color('--selection'), (index) => matched.has(index))

    const { unmanaged } = layout
    caption.hidden = !unmanaged || zoom < PEOPLE_ZOOM
    if (unmanaged)
      caption.style.transform = `translate(${(unmanaged.x - camera.x) * zoom + width / 2}px, ${(unmanaged.y - camera.y) * zoom + height / 2}px) translateY(-50%)`
    for (const [index, element] of nodes) {
      element.style.transform = listed[index]
        ? `translate(${screenX(index)}px, ${screenY(index)}px)`
        : `translate(${screenX(index)}px, ${screenY(index)}px) translateX(-50%)`
      element.toggleAttribute('data-quiet', quiet[index] === 1)
    }
    const walked = nodes.get(walkTarget)
    if (walked) {
      walked.focus({ preventScroll: true })
      walkTarget = -1
    }
    // In the graph's order, not naming order: a pan that only reorders who is named re-renders
    // nothing, and React never moves an element it keeps, so keyboard focus survives the camera.
    next.sort((a, b) => a - b)
    if (
      people !== shown.people ||
      next.length !== shown.indices.length ||
      next.some((index, at) => index !== shown.indices[at])
    ) {
      shown = { people, indices: next }
      onShown(shown)
    }
  }

  function schedule() {
    if (frame === null) frame = requestAnimationFrame(draw)
  }

  function land() {
    if (flight !== null) cancelAnimationFrame(flight)
    flight = null
  }

  /**
   * The part of the viewport the details card leaves clear: all of it beside the card, or, where
   * the card floats over the chart, the largest band beside, above or below it.
   */
  function clearArea(): Area {
    const width = host.clientWidth
    const height = host.clientHeight
    const whole = { left: 0, top: 0, right: width, bottom: height }
    const card = cover()
    if (!card) return whole
    const origin = pageOffset(host)
    const offset = pageOffset(card)
    const left = offset.left - origin.left
    const top = offset.top - origin.top
    const right = left + card.offsetWidth
    const bottom = top + card.offsetHeight
    if (right <= 0 || left >= width || bottom <= 0 || top >= height) return whole
    const size = (area: Area) =>
      Math.max(0, area.right - area.left) * Math.max(0, area.bottom - area.top)
    return [
      { left: 0, top: 0, right: left, bottom: height },
      { left: right, top: 0, right: width, bottom: height },
      { left: 0, top: 0, right: width, bottom: top },
      { left: 0, top: bottom, right: width, bottom: height },
    ].reduce((best, area) => (size(area) > size(best) ? area : best))
  }

  /**
   * Where the camera goes to show someone. A lead is framed with their reports' row under them, as
   * far out as names still read, or from the top down when it can't fit, to pan along; a list row is
   * shown at full size. With no one, the chart's opening: all of it across, centred between the
   * page's margins, and from its top down when it is taller than the page. Either is framed in the
   * area the details card leaves clear.
   */
  function framing(index: number, keepZoom: boolean): Camera {
    if (!state) return camera
    const { tree, layout } = state
    const { x, y } = layout
    const area = clearArea()
    const width = area.right - area.left
    const height = area.bottom - area.top
    // The camera centres the viewport; this centres a point in the clear area instead.
    const at = (pointX: number, pointY: number, zoom: number): Camera => ({
      x: pointX + (host.clientWidth / 2 - (area.left + area.right) / 2) / zoom,
      y: pointY + (host.clientHeight / 2 - (area.top + area.bottom) / 2) / zoom,
      zoom,
    })
    if (index < 0) {
      // Names keep their size at any zoom, so the opening is fitted to the screen room each one
      // takes there: the largest zoom at which every avatar and name lies between the margins.
      const { people } = state
      const { listed, folded } = layout
      const extent = (zoom: number) => {
        let left = Number.POSITIVE_INFINITY
        let right = Number.NEGATIVE_INFINITY
        let top = Number.POSITIVE_INFINITY
        let bottom = Number.NEGATIVE_INFINITY
        for (let node = 0; node < x.length; node++) {
          if (Number.isNaN(x[node])) continue
          const name = Math.min(WIDTH_MD, nameWidth(people, node))
          const under = folded[node] ? 2 * NAME_LEADING + GAP_ITEM : NAME_LEADING
          const half = listed[node] ? MARK / 2 : Math.max(MARK / 2, Math.min(WIDTH_SM, name) / 2)
          left = Math.min(left, x[node] * zoom - half)
          right = Math.max(right, x[node] * zoom + (listed[node] ? half + GAP_ICON + name : half))
          top = Math.min(top, y[node] * zoom - MARK / 2)
          bottom = Math.max(
            bottom,
            y[node] * zoom + MARK / 2 + (listed[node] ? 0 : GAP_ITEM + under)
          )
        }
        return { left, right, top, bottom }
      }
      const room = width - 2 * OPENING_SIDE
      const across = (zoom: number) => {
        const { left, right } = extent(zoom)
        return right - left
      }
      let zoom = 1
      if (across(zoom) > room) {
        let low = minimumZoom()
        for (let step = 0; step < 24; step++) {
          const middle = (low + zoom) / 2
          if (across(middle) > room) zoom = middle
          else low = middle
        }
        zoom = low
      }
      const { left, right, top, bottom } = extent(zoom)
      const fits = bottom - top <= height - 2 * OPENING_TOP
      return at(
        (left + right) / 2 / zoom,
        fits ? (top + bottom) / 2 / zoom : (top + height / 2 - OPENING_TOP) / zoom,
        zoom
      )
    }
    // Someone in the "No manager" list is shown beside everyone else at the top, when they all fit
    // legibly, so no other team's lead opens cut off by the edge.
    if (layout.listed[index] && tree.parent[index] === -1 && layout.unmanaged) {
      let minX = Number.POSITIVE_INFINITY
      let maxX = Number.NEGATIVE_INFINITY
      let minY = layout.unmanaged.y
      let maxY = y[index]
      for (let node = 0; node < x.length; node++) {
        if (tree.parent[node] !== -1 || Number.isNaN(x[node])) continue
        const row = layout.listed[node] === 1
        minX = Math.min(minX, x[node] - (row ? MARK / 2 : WIDTH_SM / 2))
        maxX = Math.max(maxX, x[node] + (row ? GEOMETRY.rowReach : WIDTH_SM / 2))
        minY = Math.min(minY, y[node] - MARK / 2)
        maxY = Math.max(maxY, y[node] + MARK / 2 + (row ? 0 : GAP_ITEM + NAME_LEADING))
      }
      const rootsWidth = maxX - minX + 2 * MARGIN
      const rootsHeight = maxY - minY + 2 * MARGIN
      const ceiling = keepZoom ? Math.max(camera.zoom, PEOPLE_ZOOM) : 1
      const zoom = Math.min(ceiling, width / rootsWidth, height / rootsHeight)
      if (zoom >= LEGIBLE_ZOOM) return at((minX + maxX) / 2, (minY + maxY) / 2, zoom)
    }
    if (layout.listed[index]) {
      const zoom = Math.min(MAX_ZOOM, keepZoom ? Math.max(camera.zoom, PEOPLE_ZOOM) : 1)
      // A row is centred on its line, or, in an area narrower than the row, starts near the edge.
      const shift = Math.min(GEOMETRY.rowReach / 2, Math.max(0, width / 2 - 16 - MARK / 2) / zoom)
      // Someone with no manager is shown with their whole list and its caption, when it fits.
      const { unmanaged } = layout
      if (tree.parent[index] === -1 && unmanaged) {
        let last = y[index]
        for (let node = 0; node < x.length; node++)
          if (tree.parent[node] === -1 && layout.listed[node]) last = Math.max(last, y[node])
        if ((last - unmanaged.y + 2 * MARGIN) * zoom <= height)
          return clearOfLeftEdge(at(x[index] + shift, (unmanaged.y + last) / 2, zoom), index, area)
      }
      return clearOfLeftEdge(at(x[index] + shift, y[index], zoom), index, area)
    }
    let minX = x[index]
    let maxX = x[index]
    let maxY = y[index]
    for (const child of reportsOf(tree, index)) {
      minX = Math.min(minX, x[child])
      maxX = Math.max(maxX, x[child] + (layout.listed[child] ? GEOMETRY.rowReach : 0))
      maxY = Math.max(maxY, y[child])
    }
    const teamWidth = maxX - minX + 2 * MARGIN
    const teamHeight = maxY - y[index] + 2 * MARGIN
    const fit = Math.min(width / teamWidth, height / teamHeight)
    const zoom = keepZoom
      ? Math.max(camera.zoom, PEOPLE_ZOOM)
      : Math.min(1, Math.max(LEGIBLE_ZOOM, fit))
    if (teamWidth * zoom <= width && teamHeight * zoom <= height)
      return at((minX + maxX) / 2, (y[index] + maxY) / 2, zoom)
    return at(x[index], y[index] + (height / 2 - MARGIN) / zoom, zoom)
  }

  /**
   * Moves a camera framed on a list row right by as little as it takes for no one to open cut by the
   * clear area's left edge, while the framed row still ends inside the area; otherwise leaves it.
   */
  function clearOfLeftEdge(target: Camera, index: number, area: Area): Camera {
    if (!state) return target
    const { people, layout } = state
    const { x, y, listed } = layout
    const { zoom } = target
    const edge = area.left + OPENING_SIDE
    const boxes: (readonly [number, number])[] = []
    let ownRight = Number.NEGATIVE_INFINITY
    for (let node = 0; node < x.length; node++) {
      if (Number.isNaN(x[node])) continue
      const centreY = (y[node] - target.y) * zoom + host.clientHeight / 2
      if (centreY < area.top || centreY > area.bottom) continue
      const name = Math.min(WIDTH_MD, nameWidth(people, node))
      const half = listed[node] ? MARK / 2 : Math.max(MARK / 2, Math.min(WIDTH_SM, name) / 2)
      const centreX = (x[node] - target.x) * zoom + host.clientWidth / 2
      const right = centreX + (listed[node] ? half + GAP_ICON + name : half)
      boxes.push([centreX - half, right])
      if (node === index) ownRight = right
    }
    const room = area.right - OPENING_SIDE - ownRight
    const cut = (shift: number) =>
      boxes.some(([left, right]) => left + shift < edge && right + shift > edge)
    if (!cut(0)) return target
    const shift = boxes
      .map(([left]) => edge - left)
      .filter((candidate) => candidate > 0 && candidate <= room)
      .sort((a, b) => a - b)
      .find((candidate) => !cut(candidate))
    return shift === undefined ? target : { ...target, x: target.x - shift / zoom }
  }

  /** Eases the camera to frame someone (or, with -1, the opening); reduced motion jumps there. */
  function head(index: number, keepZoom: boolean) {
    land()
    aim = { index, keepZoom }
    const target = framing(index, keepZoom)
    if (reducedMotion.matches) {
      camera = target
      schedule()
      return
    }
    const from = camera
    const start = performance.now()
    // Timed on the clock `start` came from: a frame's own timestamp can predate it.
    const step = () => {
      const progress = Math.min(1, Math.max(0, (performance.now() - start) / FLIGHT_MS))
      const eased = progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2
      camera = {
        x: from.x + (target.x - from.x) * eased,
        y: from.y + (target.y - from.y) * eased,
        zoom: from.zoom * (target.zoom / from.zoom) ** eased,
      }
      draw()
      flight = progress < 1 ? requestAnimationFrame(step) : null
    }
    flight = requestAnimationFrame(step)
  }

  function minimumZoom() {
    if (!state) return MIN_ZOOM
    const { minX, minY, maxX, maxY } = state.layout.bounds
    const across = Math.max(maxX - minX, maxY - minY) + 2 * MARGIN
    return Math.min(MIN_ZOOM, Math.min(host.clientWidth, host.clientHeight) / across)
  }

  /** Keeps the nearest person within half the viewport of its centre, so panning never loses the chart. */
  function contain(next: Camera): Camera {
    if (!state) return next
    const { x, y } = state.layout
    let nearest = Number.POSITIVE_INFINITY
    let nearestX = next.x
    let nearestY = next.y
    for (let index = 0; index < x.length; index++) {
      const distance = (x[index] - next.x) ** 2 + (y[index] - next.y) ** 2
      if (distance < nearest) {
        nearest = distance
        nearestX = x[index]
        nearestY = y[index]
      }
    }
    const reach = Math.min(host.clientWidth, host.clientHeight) / 2 / next.zoom
    const distance = Math.sqrt(nearest)
    if (distance <= reach) return next
    const keep = reach / distance
    return {
      x: nearestX + (next.x - nearestX) * keep,
      y: nearestY + (next.y - nearestY) * keep,
      zoom: next.zoom,
    }
  }

  function zoomAround(factor: number, clientX: number, clientY: number) {
    const bounds = host.getBoundingClientRect()
    const offsetX = clientX - bounds.left - bounds.width / 2
    const offsetY = clientY - bounds.top - bounds.height / 2
    const zoom = Math.min(MAX_ZOOM, Math.max(minimumZoom(), camera.zoom * factor))
    aim = null
    camera = contain({
      x: camera.x + offsetX / camera.zoom - offsetX / zoom,
      y: camera.y + offsetY / camera.zoom - offsetY / zoom,
      zoom,
    })
    schedule()
  }

  function panBy(deltaX: number, deltaY: number) {
    aim = null
    camera = contain({
      x: camera.x + deltaX / camera.zoom,
      y: camera.y + deltaY / camera.zoom,
      zoom: camera.zoom,
    })
    schedule()
  }

  const wheel = (event: WheelEvent) => {
    event.preventDefault()
    land()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? FOCUS_NAME_LEADING : 1
    if (event.ctrlKey || event.metaKey)
      zoomAround(Math.exp((-event.deltaY * unit) / 200), event.clientX, event.clientY)
    else panBy(event.deltaX * unit, event.deltaY * unit)
  }

  // A press that moves past a few pixels pans (two fingers pinch); one that doesn't stays a click.
  // A touch picks when it lifts rather than through the click a browser may or may not send after
  // it: the stage cancels that click, so a pan never picks and a tap picks exactly once.
  const pointers = new Map<number, { x: number; y: number }>()
  let dragging = false
  let pressedAt = { x: 0, y: 0 }
  let pressed: EventTarget | null = null
  const down = (event: PointerEvent) => {
    if (event.button !== 0) return
    land()
    // A primary press starts a gesture afresh, dropping any pointer whose lift never arrived.
    if (event.isPrimary) {
      pointers.clear()
      pressedAt = { x: event.clientX, y: event.clientY }
      pressed = event.target
      dragging = false
    } else dragging = true
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }
  const move = (event: PointerEvent) => {
    const previous = pointers.get(event.pointerId)
    if (!previous) return
    if (!dragging) {
      if (Math.hypot(event.clientX - pressedAt.x, event.clientY - pressedAt.y) < DRAG_START) return
      dragging = true
      host.setPointerCapture(event.pointerId)
    }
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1]
    if (other) {
      const before = Math.hypot(previous.x - other.x, previous.y - other.y)
      const after = Math.hypot(event.clientX - other.x, event.clientY - other.y)
      if (before > 0)
        zoomAround(after / before, (event.clientX + other.x) / 2, (event.clientY + other.y) / 2)
    } else panBy(previous.x - event.clientX, previous.y - event.clientY)
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY })
  }
  const up = (event: PointerEvent) => {
    const tap =
      event.type === 'pointerup' &&
      event.pointerType === 'touch' &&
      !dragging &&
      pointers.has(event.pointerId)
    pointers.delete(event.pointerId)
    if (host.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId)
    const person = tap && pressed instanceof Element ? pressed.closest('button') : null
    if (person && host.contains(person)) person.click()
  }
  const cancelTouchClick = (event: TouchEvent) => {
    if (event.cancelable) event.preventDefault()
  }
  /** Frames the camera's aim again after the chart or the room around it changed. */
  function reframe(flying = flight !== null) {
    if (!aim) return
    if (flying) head(aim.index, aim.keepZoom)
    else camera = framing(aim.index, aim.keepZoom)
  }

  const resized = new ResizeObserver(() => {
    onResize(host.clientWidth)
    reframe()
    schedule()
  })
  resized.observe(host)
  const themed = new MutationObserver(schedule)
  themed.observe(document.documentElement, { attributes: true })
  const scheme = window.matchMedia('(prefers-color-scheme: dark)')
  scheme.addEventListener('change', schedule)
  host.addEventListener('wheel', wheel, { passive: false })
  host.addEventListener('pointerdown', down)
  host.addEventListener('pointermove', move)
  host.addEventListener('pointerup', up)
  host.addEventListener('pointercancel', up)
  host.addEventListener('touchend', cancelTouchClick, { passive: false })

  return {
    /**
     * Takes the latest props: a new focus flies to it, a new current match flies to it. When teams
     * open or fold, the camera first moves with the person chosen, so they stay where they were
     * clicked while the chart reflows around them.
     */
    update(next: WebState) {
      const previous = state
      state = next
      const rest = next.focusIndex >= 0 ? next.focusIndex : next.homeIndex
      if (!previous) {
        // A search typed while the chart loaded, or linked to, opens on its match as one typed after.
        const first = next.currentMatch >= 0 ? next.currentMatch : rest
        aim = { index: first, keepZoom: false }
        camera = framing(first, false)
        schedule()
        return
      }
      const relaid = previous.layout !== next.layout
      const flying = flight !== null
      let kept = !relaid
      if (relaid) {
        land()
        const follow = (index: number) => {
          const deltaX = next.layout.x[index] - previous.layout.x[index]
          const deltaY = next.layout.y[index] - previous.layout.y[index]
          if (!Number.isFinite(deltaX) || !Number.isFinite(deltaY)) return false
          camera = { x: camera.x + deltaX, y: camera.y + deltaY, zoom: camera.zoom }
          return true
        }
        // Whoever is picked, or was, stays where they were; failing that, whoever was nearest the
        // middle and is still on the chart.
        const nearest = () => {
          let found = -1
          let best = Number.POSITIVE_INFINITY
          for (let index = 0; index < next.layout.x.length; index++) {
            if (Number.isNaN(next.layout.x[index])) continue
            const distance =
              (previous.layout.x[index] - camera.x) ** 2 +
              (previous.layout.y[index] - camera.y) ** 2
            if (distance < best) {
              best = distance
              found = index
            }
          }
          return found
        }
        kept = follow(next.focusIndex) || follow(previous.focusIndex) || follow(nearest())
        if (aim && aim.index >= 0 && Number.isNaN(next.layout.x[aim.index])) aim = null
      }
      if (next.focusIndex >= 0 && previous.focusIndex !== next.focusIndex) {
        // Picking someone by keyboard keeps keyboard focus on them while the chart moves.
        const active = document.activeElement
        if (active === document.body || host.contains(active)) walkTarget = next.focusIndex
        head(next.focusIndex, false)
      } else if (next.currentMatch >= 0 && previous.currentMatch !== next.currentMatch)
        head(next.currentMatch, true)
      else if (
        next.focusIndex < 0 &&
        (previous.focusIndex >= 0 || !kept || previous.homeIndex !== next.homeIndex)
      )
        // No one picked any more: back to where the chart rests.
        head(next.homeIndex, false)
      // The chart reflowed under the camera: frame its aim again, finishing a flight cut short.
      else if (relaid) reframe(flying)
      schedule()
    },
    show(index: number) {
      head(index, false)
    },
    /** Moves keyboard focus to someone where they are, drawing them if they aren't yet. */
    focus(index: number) {
      const node = nodes.get(index)
      if (node) node.focus({ preventScroll: true })
      else {
        walkTarget = index
        schedule()
      }
    },
    /** Moves keyboard focus to someone, bringing them into view first. */
    walkTo(index: number) {
      walkTarget = index
      head(index, true)
    },
    attach(index: number, element: HTMLElement) {
      nodes.set(index, element)
    },
    detach(index: number) {
      nodes.delete(index)
    },

    draw,
    destroy() {
      live = false
      land()
      if (frame !== null) cancelAnimationFrame(frame)
      resized.disconnect()
      themed.disconnect()
      scheme.removeEventListener('change', schedule)
      host.removeEventListener('wheel', wheel)
      host.removeEventListener('pointerdown', down)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', up)
      host.removeEventListener('pointercancel', up)
      host.removeEventListener('touchend', cancelTouchClick)
    },
  }
}

type WebView = ReturnType<typeof createWebView>

export interface PeopleWebHandle {
  /** Brings someone into view as a focus does, even when they are already in focus. */
  show: (index: number) => void
  /** Moves keyboard focus to someone, such as the person whose card just closed. */
  focus: (index: number) => void
}

interface PeopleWebProps {
  people: readonly GraphPerson[]
  tree: PeopleTree
  focusIndex: number
  /**
   * Where the chart rests with no one picked: someone it frames at a size that reads, or -1 for the
   * whole chart's opening.
   */
  homeIndex: number
  /** Search matches, best first; empty with no search. The chart lights them. */
  matches: readonly number[]
  /** The match the search is on, or -1: its team opens and the camera frames it. */
  currentMatch: number
  /** Someone whose team stays open with no one picked, so focus can return to them; or -1. */
  keepOpen: number
  /** Picks someone, opening their card. */
  onSelect: (memberId: string) => void
  /** The details card floating over the chart: the camera frames people clear of it. */
  cover: RefObject<HTMLElement | null>
  ref?: Ref<PeopleWebHandle>
}

interface PersonNodeProps {
  index: number
  person: GraphPerson
  focused: boolean
  /** Laid out as a row in a listed team, avatar beside name, rather than under a lead. */
  row: boolean
  /** People folded under this lead, shown as a headcount. */
  hidden: number
  /** A search match, ringed in the accent its dot has zoomed out. */
  matched: boolean
  /** The match the search is on, ringed more strongly and named in full ink. */
  current: boolean
  nodeRef: RefCallback<HTMLButtonElement>
  onSelect: (memberId: string) => void
  onWalk: (key: string, index: number) => boolean
}

/** One person drawn as an element; memoized so a change in who is drawn re-renders only them. */
const PersonNode = memo(function PersonNode({
  index,
  person,
  focused,
  row,
  hidden,
  matched,
  current,
  nodeRef,
  onSelect,
  onWalk,
}: PersonNodeProps) {
  return (
    <button
      ref={nodeRef}
      type='button'
      className={cn(
        'group pointer-events-none absolute top-0 left-0 flex cursor-pointer rounded-md border-0 bg-transparent p-0 hover:z-10 focus-visible:z-10',
        focusRingOutsetClass,
        row
          ? cn('-mt-3 -ml-3 w-max flex-row gap-2 text-start', focused ? 'max-w-84' : 'max-w-53')
          : cn('flex-col items-center text-center', focused ? '-mt-4 w-45' : '-mt-3 w-26'),
        focused && 'z-10'
      )}
      aria-current={focused || undefined}
      aria-label={[person.name, person.title, hidden > 0 && headcount(hidden)]
        .filter(Boolean)
        .join(', ')}
      onClick={() => onSelect(person.memberId)}
      onKeyDown={(event) => {
        if (onWalk(event.key, index)) event.preventDefault()
      }}
    >
      <span
        className={cn(
          'pointer-events-auto grid flex-none rounded-full bg-[var(--bg)]',
          matched && cn('ring-[var(--selection)]', current ? 'ring-2' : 'ring-1')
        )}
      >
        <Avatar
          size={focused && !row ? 'md' : 'sm'}
          name={person.name}
          src={person.image}
          aria-hidden
        />
      </span>
      <span
        className={cn(
          // A name with no room beside its neighbours shows only while its person is
          // pointed at or focused, and takes no pointer until then.
          'pointer-events-auto flex max-w-full min-w-0 [[data-quiet]:not(:hover):not(:focus-visible)>&]:opacity-0 [[data-quiet]:not(:hover)>&]:pointer-events-none',
          // A lead's label is one solid block from its avatar down, so the line to its team starts
          // under the text rather than running through it.
          row
            ? 'flex-row items-baseline gap-2'
            : 'flex-col items-center gap-0.5 rounded-md bg-[var(--bg)] pt-0.5'
        )}
      >
        <span
          className={cn(
            'flex max-w-full min-w-0 justify-center rounded-md group-hover:text-[var(--text-primary)]',
            focused ? 'text-sm' : 'text-caption',
            'bg-[var(--bg)]',
            focused || current ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
          )}
        >
          <OverflowText label={person.name} focusTarget='nearest-interactive' />
        </span>
        {focused && person.title && (
          <span className='flex max-w-full min-w-0 justify-center rounded-md bg-[var(--bg)] text-caption text-[var(--text-muted)]'>
            <OverflowText label={person.title} focusTarget='nearest-interactive' />
          </span>
        )}
        {hidden > 0 && (
          <span className='rounded-md bg-[var(--bg)] text-caption text-[var(--text-muted)]'>
            {headcount(hidden)}
          </span>
        )}
      </span>
    </button>
  )
})

/**
 * The organization as one top-down chart you pan and zoom: reporting lines and, zoomed out, people
 * as dots, drawn on a canvas; zoomed in, the people in view as avatars and names you can choose.
 * Only what is in view is drawn, and the camera moves outside React, so a chart of thousands pans
 * at the display's rate. Arrow keys walk the chart as drawn: up and down a list's rows or between a
 * manager and the report below, sideways between the teams side by side; Enter picks.
 */
export function PeopleWeb({
  people,
  tree,
  focusIndex,
  homeIndex,
  matches,
  currentMatch,
  keepOpen,
  onSelect,
  cover,
  ref,
}: PeopleWebProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const caption = useRef<HTMLSpanElement>(null)
  const view = useRef<WebView | null>(null)
  const [shown, setShown] = useState<ShownPeople>({ people: [], indices: [] })
  const [reach, setReach] = useState(0)
  const layout = useMemo(() => {
    const opened = new Set<number>()
    for (const start of [focusIndex, homeIndex, currentMatch, keepOpen])
      for (let node = start; node !== -1 && !opened.has(node); node = tree.parent[node])
        opened.add(node)
    return layoutPeopleChart(tree, GEOMETRY, opened, reach)
  }, [tree, focusIndex, homeIndex, currentMatch, keepOpen, reach])

  const state = useMemo<WebState>(() => {
    const path = new Set<number>()
    for (let node = focusIndex; node !== -1 && !path.has(node); node = tree.parent[node])
      path.add(node)
    const anchors =
      focusIndex >= 0
        ? [tree.parent[focusIndex], ...reportsOf(tree, focusIndex)]
        : homeIndex >= 0
          ? [homeIndex, tree.parent[homeIndex], ...reportsOf(tree, homeIndex)]
          : [
              ...tree.tops,
              ...Array.from(tree.tops).flatMap((top) => Array.from(reportsOf(tree, top))),
            ]
    return {
      people,
      tree,
      layout,
      focusIndex,
      homeIndex,
      matches,
      matched: new Set(matches),
      currentMatch,
      path,
      anchors: anchors.slice(0, MAX_NAMED),
    }
  }, [people, tree, layout, focusIndex, homeIndex, matches, currentMatch])

  useLayoutEffect(() => {
    if (!viewport.current || !canvas.current || !caption.current) return
    const measureReach = (width: number) => setReach(reachOf(width))
    const created = createWebView(
      viewport.current,
      canvas.current,
      caption.current,
      setShown,
      measureReach,
      () => cover.current
    )
    measureReach(viewport.current.clientWidth)
    view.current = created
    return () => {
      created.destroy()
      view.current = null
    }
  }, [cover])
  useLayoutEffect(() => view.current?.update(state), [state])
  useLayoutEffect(() => view.current?.draw(), [shown])
  useImperativeHandle(
    ref,
    () => ({
      show: (index) => view.current?.show(index),
      focus: (index) => view.current?.focus(index),
    }),
    []
  )

  const walk = useCallback(
    (key: string, index: number): boolean => {
      const step = ARROW_STEPS.get(key)
      if (!step) return false
      const target = stepPeopleChart(tree, layout, index, step)
      if (target >= 0) view.current?.walkTo(target)
      return true
    },
    [tree, layout]
  )

  // One ref callback per index of the current people, kept across renders, so a re-render doesn't
  // detach and reattach every person drawn; a refetch starts afresh, since its indexes name others.
  const attachers = useRef<{
    people: readonly GraphPerson[]
    byIndex: Map<number, RefCallback<HTMLButtonElement>>
  } | null>(null)
  const attacherOf = (index: number) => {
    if (attachers.current?.people !== people) attachers.current = { people, byIndex: new Map() }
    let attacher = attachers.current.byIndex.get(index)
    if (!attacher) {
      attacher = (element) => {
        if (!element) return
        view.current?.attach(index, element)
        return () => view.current?.detach(index)
      }
      attachers.current.byIndex.set(index, attacher)
    }
    return attacher
  }

  return (
    <section aria-label='Org chart' className={cn('flex min-h-0 flex-1', CHART_FADE_X_CLASS)}>
      <div
        ref={viewport}
        className={cn(
          'relative min-w-0 flex-1 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing',
          CHART_FADE_Y_CLASS
        )}
      >
        <canvas ref={canvas} className='absolute inset-0 size-full' />
        <span
          ref={caption}
          hidden
          className='pointer-events-none absolute top-0 left-0 text-caption whitespace-nowrap text-[var(--text-muted)]'
        >
          No manager
        </span>
        {(shown.people === people ? shown.indices : []).map((index) => (
          <PersonNode
            key={people[index].memberId}
            index={index}
            person={people[index]}
            focused={index === focusIndex}
            row={layout.listed[index] === 1}
            hidden={layout.folded[index]}
            matched={state.matched.has(index)}
            current={index === state.currentMatch}
            nodeRef={attacherOf(index)}
            onSelect={onSelect}
            onWalk={walk}
          />
        ))}
      </div>
    </section>
  )
}
