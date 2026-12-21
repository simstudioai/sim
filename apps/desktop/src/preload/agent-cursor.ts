import { ipcRenderer } from 'electron'
import {
  AGENT_CURSOR_CHANNEL,
  AGENT_CURSOR_FADE_MS,
  type AgentCursorTarget,
} from '@/shared/agent-cursor'

/**
 * Animates the agent cursor's own page. The motion matches the cursor the Mac helper draws over
 * native apps; change both together.
 */

const SAMPLES = 30
/** Marks the animations that move the cursor to a target, as opposed to its fades. */
const GLIDE = 'glide'
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

let position: { x: number; y: number } | null = null
let arrivesAt = 0

function element(id: string): Element {
  const found = document.getElementById(id)
  if (!found) throw new Error(`The agent cursor page has no #${id}`)
  return found
}

function fade(opacity: 0 | 1): void {
  element('travel').animate(
    { opacity },
    { duration: opacity ? 150 : AGENT_CURSOR_FADE_MS, easing: 'ease-in-out', fill: 'forwards' }
  )
}

/**
 * Leaves quickly and settles without a bounce, along one shallow arc. Moves add up, so one that
 * starts mid-flight bends the path instead of restarting it. Returns when it has all but arrived.
 */
function glide(dx: number, dy: number): number {
  const distance = Math.hypot(dx, dy)
  if (distance <= 1) return 0
  // Critically damped: 90% of the way after about 3.9 / rate seconds.
  const rate = Math.max(13, 20 - distance / 150)
  const duration = 9 / rate
  const bend = Math.min(distance * 0.12, 36) * (dx < 0 ? -1 : 1)
  const keyframes = Array.from({ length: SAMPLES + 1 }, (_, index) => {
    const phase = (rate * duration * index) / SAMPLES
    const progress = index === SAMPLES ? 1 : 1 - (1 + phase) * Math.exp(-phase)
    const left = 1 - progress
    const arc = 4 * progress * left * bend
    return {
      translate: `${-dx * left + (dy / distance) * arc}px ${-dy * left - (dx / distance) * arc}px`,
    }
  })
  element('travel').animate(keyframes, {
    id: GLIDE,
    duration: duration * 1000,
    composite: 'add',
  })
  return 3900 / rate
}

function stopGliding(): void {
  for (const animation of element('travel').getAnimations())
    if (animation.id === GLIDE) animation.cancel()
}

/** Floats gently until the next move, so a thinking agent never looks stuck. */
function float(delay: number): void {
  const hover = element('hover')
  const from = getComputedStyle(hover).translate
  for (const animation of hover.getAnimations()) animation.cancel()
  hover.animate({ translate: [from, '0 0'] }, { duration: 150, easing: 'ease-out' })
  hover.animate(
    { translate: ['0 0', '0 -4px'] },
    {
      duration: 1200,
      delay: delay + 600,
      direction: 'alternate',
      easing: 'ease-in-out',
      iterations: Number.POSITIVE_INFINITY,
    }
  )
}

function dip(delay: number): void {
  element('mark').animate({ scale: [1, 0.86, 1] }, { duration: 200, delay, easing: 'ease-out' })
  element('edge').animate({ strokeOpacity: [1, 0.72] }, { duration: 400, delay })
}

function show({ x, y, press }: NonNullable<AgentCursorTarget>): void {
  const travel = element('travel')
  if (!(travel instanceof HTMLElement)) return
  const from = position
  position = { x, y }
  travel.style.translate = `${x}px ${y}px`
  if (!from) {
    arrivesAt = 0
    // One still running would offset the place the cursor appears.
    stopGliding()
    fade(1)
  }
  if (reducedMotion.matches) return
  const now = performance.now()
  if (from) {
    const travelTime = glide(x - from.x, y - from.y)
    if (travelTime > 0) arrivesAt = now + travelTime
  }
  const delay = Math.max(0, arrivesAt - now)
  float(delay)
  if (press) dip(delay)
}

ipcRenderer.on(AGENT_CURSOR_CHANNEL, (_event, target: AgentCursorTarget) => {
  if (target) {
    show(target)
  } else if (position) {
    position = null
    fade(0)
  }
})

reducedMotion.addEventListener('change', () => {
  if (!reducedMotion.matches) return
  stopGliding()
  for (const id of ['hover', 'mark', 'edge'])
    for (const animation of element(id).getAnimations()) animation.cancel()
})
