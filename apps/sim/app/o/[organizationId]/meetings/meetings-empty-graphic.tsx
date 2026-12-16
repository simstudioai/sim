import { cn } from '@sim/emcn'
import { HAIRLINE } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state/hairline'
import { MASK_NO_REPEAT } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state/mask'

/** The other resource graphics' skeleton ink: see `INK` in `tables-empty-state.tsx`. */
const INK = {
  title: 'color-mix(in srgb, var(--text-secondary) 30%, transparent)',
  detail: 'color-mix(in srgb, var(--text-secondary) 15%, transparent)',
  mark: 'color-mix(in srgb, var(--text-secondary) 46%, var(--bg))',
} as const

/** The sim-links directory's falloff: a meetings list is the same repeating structure. */
const LIST_FADE =
  '[-webkit-mask-image:linear-gradient(to_bottom,#000_44%,transparent_100%)] [mask-image:linear-gradient(to_bottom,#000_44%,transparent_100%)]'

interface MeetingRow {
  title: number
  summary: number
  date: number
}

/** The newest meeting leads, held in a card, inside the fade's opaque head. */
const ROWS: readonly MeetingRow[] = [
  { title: 70, summary: 118, date: 28 },
  { title: 54, summary: 132, date: 24 },
  { title: 82, summary: 102, date: 28 },
  { title: 62, summary: 124, date: 26 },
]

const ROW_PITCH = 38
/** A recording's sound, as the held row's mark: bar heights from its middle line. */
const WAVE = [3, 7, 11, 6, 9, 4, 7, 3] as const
const WAVE_X = 14
const WAVE_GAP = 4
const TITLE_X = WAVE_X + WAVE.length * WAVE_GAP + 8

/** A meetings list: titles with their summaries and dates, the newest held in a card. */
export function MeetingsEmptyGraphic() {
  return (
    <svg
      viewBox='0 0 286 148'
      width={286}
      height={148}
      fill='none'
      aria-hidden='true'
      focusable='false'
      className={cn('block max-w-none shrink-0', LIST_FADE, MASK_NO_REPEAT)}
    >
      {ROWS.map((row, index) => {
        const y = 6 + index * ROW_PITCH
        const held = index === 0
        const middle = y + 16
        return (
          <g key={y}>
            {held ? (
              <>
                <rect
                  x='0.5'
                  y={y - 2}
                  width='285'
                  height='36'
                  rx='8'
                  fill='var(--surface-2)'
                  {...HAIRLINE}
                />
                {WAVE.map((height, bar) => (
                  <line
                    key={WAVE_X + bar * WAVE_GAP}
                    x1={WAVE_X + bar * WAVE_GAP}
                    x2={WAVE_X + bar * WAVE_GAP}
                    y1={middle - height / 2}
                    y2={middle + height / 2}
                    stroke={INK.mark}
                    strokeWidth={1.6}
                    strokeLinecap='round'
                  />
                ))}
              </>
            ) : null}
            <rect
              x={TITLE_X}
              y={y + 9}
              width={row.title}
              height='4'
              rx='2'
              fill={held ? INK.mark : INK.title}
            />
            <rect x={TITLE_X} y={y + 19} width={row.summary} height='4' rx='2' fill={INK.detail} />
            <rect
              x={285 - 12 - row.date}
              y={y + 14}
              width={row.date}
              height='4'
              rx='2'
              fill={INK.detail}
            />
          </g>
        )
      })}
    </svg>
  )
}
