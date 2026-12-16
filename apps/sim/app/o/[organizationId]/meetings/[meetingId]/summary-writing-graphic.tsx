'use client'

import { cn, usePrefersReducedMotion } from '@sim/emcn'
import { HAIRLINE } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state/hairline'
import { MASK_NO_REPEAT } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state/mask'

/** The other resource graphics' skeleton ink: see `INK` in `tables-empty-state.tsx`. */
const INK = {
  title: 'color-mix(in srgb, var(--text-secondary) 30%, transparent)',
  detail: 'color-mix(in srgb, var(--text-secondary) 15%, transparent)',
} as const

const PAGE_FADE =
  '[-webkit-mask-image:linear-gradient(to_bottom,#000_58%,transparent_100%)] [mask-image:linear-gradient(to_bottom,#000_58%,transparent_100%)]'

interface Line {
  x: number
  y: number
  width: number
  ink: string
  bullet?: boolean
}

/** A summary page: its gist, a topic with its points, then Next steps. */
const LINES: readonly Line[] = [
  { x: 20, y: 22, width: 168, ink: INK.title },
  { x: 20, y: 32, width: 112, ink: INK.title },
  { x: 20, y: 54, width: 64, ink: INK.title },
  { x: 32, y: 68, width: 150, ink: INK.detail, bullet: true },
  { x: 32, y: 80, width: 122, ink: INK.detail, bullet: true },
  { x: 20, y: 102, width: 72, ink: INK.title },
  { x: 32, y: 116, width: 136, ink: INK.detail, bullet: true },
  { x: 32, y: 128, width: 98, ink: INK.detail, bullet: true },
]

/**
 * One pass; the timings below are fractions of it. Each line writes in turn, the page holds, then
 * fades and starts over. One shared timeline keeps the lines in step, which per-line CSS delays
 * cannot.
 */
const CYCLE = '6s'
const FIRST = 0.04
const STAGGER = 0.07
const WRITE = 0.08
const FADE_FROM = 0.86
const FADE_TO = 0.96
const EASE_OUT = '0.16 1 0.3 1'

/** A line's timing: nothing, then written over `WRITE`, then held to the end of the pass. */
function writeTimes(index: number): { keyTimes: string; keySplines: string } {
  const start = FIRST + index * STAGGER
  return {
    keyTimes: `0;${start};${start + WRITE};1`,
    keySplines: `0 0 1 1;${EASE_OUT};0 0 1 1`,
  }
}

/**
 * A summary page writing itself, line after line, then starting over. SVG animation ignores the
 * app's reduced-motion rule, so it is drawn still where motion is turned down.
 */
export function SummaryWritingGraphic() {
  const still = usePrefersReducedMotion()
  return (
    <svg
      viewBox='0 0 224 148'
      width={224}
      height={148}
      fill='none'
      aria-hidden='true'
      focusable='false'
      className={cn('block max-w-none shrink-0', PAGE_FADE, MASK_NO_REPEAT)}
    >
      <rect
        x='0.5'
        y='0.5'
        width='223'
        height='160'
        rx='10'
        fill='var(--surface-2)'
        {...HAIRLINE}
      />
      <g>
        {still ? null : (
          <animate
            attributeName='opacity'
            values='1;1;0;0'
            keyTimes={`0;${FADE_FROM};${FADE_TO};1`}
            dur={CYCLE}
            repeatCount='indefinite'
          />
        )}
        {LINES.map((line, index) => {
          const timing = writeTimes(index)
          return (
            <g key={`${line.x}-${line.y}`}>
              {line.bullet ? (
                <circle cx={line.x - 7} cy={line.y + 2} r='1.6' fill={INK.title}>
                  {still ? null : (
                    <animate
                      attributeName='opacity'
                      values='0;0;1;1'
                      calcMode='spline'
                      {...timing}
                      dur={CYCLE}
                      repeatCount='indefinite'
                    />
                  )}
                </circle>
              ) : null}
              <rect x={line.x} y={line.y} width={line.width} height='4' rx='2' fill={line.ink}>
                {still ? null : (
                  <animate
                    attributeName='width'
                    values={`0;0;${line.width};${line.width}`}
                    calcMode='spline'
                    {...timing}
                    dur={CYCLE}
                    repeatCount='indefinite'
                  />
                )}
              </rect>
            </g>
          )
        })}
      </g>
    </svg>
  )
}
