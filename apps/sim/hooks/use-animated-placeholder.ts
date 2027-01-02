import { useEffect, useRef, useState } from 'react'
import { usePrefersReducedMotion } from '@sim/emcn'

const PLACEHOLDER = {
  prefix: 'Ask Sim to ',
  suffixes: [
    'respond to my emails…',
    'find and track leads…',
    'DM me Linear updates on Slack…',
    'track GitHub commits…',
  ],
} as const

/** An empty chat's composer where the typing animation doesn't run: Home's prompt, held still. */
export const COMPOSER_PROMPT_PLACEHOLDER = `${PLACEHOLDER.prefix.trimEnd()}…`

const TYPE_SPEED_MS = 60
const DELETE_SPEED_MS = 35
const PAUSE_AFTER_TYPING_MS = 2000
const PAUSE_AFTER_DELETING_MS = 400

/**
 * Home's composer placeholder, typing each suggestion in turn. It plays once and rests on the last
 * suggestion, and stops on the current one as soon as `held` (the field is focused) or the user
 * prefers reduced motion, so it never moves on its own for long (WCAG 2.2.2).
 */
export function useAnimatedPlaceholder(enabled = true, held = false): string {
  const { prefix, suffixes } = PLACEHOLDER
  const [text, setText] = useState<string>(prefix)
  const reducedMotion = usePrefersReducedMotion()
  const stateRef = useRef({
    suffixIndex: 0,
    charIndex: 0,
    phase: 'typing' as 'typing' | 'paused' | 'deleting' | 'waiting' | 'done',
  })

  useEffect(() => {
    stateRef.current = { suffixIndex: 0, charIndex: 0, phase: 'typing' }
    setText(prefix)
  }, [enabled, prefix])

  useEffect(() => {
    if (!enabled) return
    if (held || reducedMotion) {
      setText(prefix + suffixes[stateRef.current.suffixIndex])
      return
    }

    const tick = (): number | null => {
      const s = stateRef.current
      const suffix = suffixes[s.suffixIndex]

      switch (s.phase) {
        case 'typing': {
          s.charIndex++
          setText(prefix + suffix.slice(0, s.charIndex))
          if (s.charIndex >= suffix.length) {
            if (s.suffixIndex === suffixes.length - 1) {
              s.phase = 'done'
              return null
            }
            s.phase = 'paused'
            return PAUSE_AFTER_TYPING_MS
          }
          return TYPE_SPEED_MS
        }
        case 'paused': {
          s.phase = 'deleting'
          return DELETE_SPEED_MS
        }
        case 'deleting': {
          s.charIndex--
          setText(prefix + suffix.slice(0, s.charIndex))
          if (s.charIndex <= 0) {
            s.phase = 'waiting'
            return PAUSE_AFTER_DELETING_MS
          }
          return DELETE_SPEED_MS
        }
        case 'waiting': {
          s.suffixIndex++
          s.charIndex = 0
          s.phase = 'typing'
          return TYPE_SPEED_MS
        }
        case 'done':
          return null
      }
    }

    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      const delay = tick()
      timer = delay === null ? undefined : setTimeout(schedule, delay)
    }
    timer = setTimeout(schedule, TYPE_SPEED_MS)

    return () => clearTimeout(timer)
  }, [enabled, held, reducedMotion, prefix, suffixes])

  return enabled ? text : prefix
}
