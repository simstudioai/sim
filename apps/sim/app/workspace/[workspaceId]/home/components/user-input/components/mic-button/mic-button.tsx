'use client'

import { memo, useEffect, useRef } from 'react'
import { Chip, cn, Tooltip, usePrefersReducedMotion } from '@sim/emcn'
import { Mic } from '@sim/emcn/icons'

const WAVEFORM_BAR_COUNT = 5
const WAVEFORM_MIN_HEIGHT = 1
const WAVEFORM_MAX_HEIGHT = 14
const WAVEFORM_CENTER = 9
const WAVEFORM_EASING = 0.24

interface MicButtonProps {
  isListening: boolean
  audioLevels: Float32Array
  onToggle: () => void
}

interface VoiceWaveformProps {
  audioLevels: Float32Array
  isListening: boolean
}

function VoiceWaveform({ audioLevels, isListening }: VoiceWaveformProps) {
  const prefersReducedMotion = usePrefersReducedMotion()
  const barRefs = useRef<Array<SVGLineElement | null>>([])

  useEffect(() => {
    if (!isListening || prefersReducedMotion) return

    const heights = new Float32Array(WAVEFORM_BAR_COUNT).fill(WAVEFORM_MIN_HEIGHT)
    let animationFrameId = 0

    const draw = () => {
      for (let index = 0; index < WAVEFORM_BAR_COUNT; index++) {
        const level = audioLevels[index] ?? 0
        const targetHeight =
          WAVEFORM_MIN_HEIGHT +
          Math.sqrt(Math.max(0, level)) * (WAVEFORM_MAX_HEIGHT - WAVEFORM_MIN_HEIGHT)
        heights[index] += (targetHeight - heights[index]) * WAVEFORM_EASING

        const bar = barRefs.current[index]
        if (!bar) continue
        const halfHeight = heights[index] / 2
        bar.setAttribute('y1', String(WAVEFORM_CENTER - halfHeight))
        bar.setAttribute('y2', String(WAVEFORM_CENTER + halfHeight))
      }

      animationFrameId = window.requestAnimationFrame(draw)
    }

    animationFrameId = window.requestAnimationFrame(draw)
    return () => window.cancelAnimationFrame(animationFrameId)
  }, [audioLevels, isListening, prefersReducedMotion])

  return (
    <svg aria-hidden viewBox='0 0 18 18' className='size-4 overflow-hidden'>
      {Array.from({ length: WAVEFORM_BAR_COUNT }, (_, index) => {
        const x = 3 + index * 3
        return (
          <line
            key={x}
            ref={(element) => {
              barRefs.current[index] = element
            }}
            x1={x}
            x2={x}
            y1={WAVEFORM_CENTER - WAVEFORM_MIN_HEIGHT / 2}
            y2={WAVEFORM_CENTER + WAVEFORM_MIN_HEIGHT / 2}
            stroke='currentColor'
            strokeLinecap='round'
            strokeWidth='1.5'
          />
        )
      })}
    </svg>
  )
}

/**
 * The composer's voice toggle: a round icon chip like its `+` and `/` siblings, selected while
 * listening, when the mic glyph gives way to the live waveform. Its name stays `Voice input` with
 * `aria-pressed` carrying the state; the tooltip names the action a press takes.
 */
export const MicButton = memo(function MicButton({
  isListening,
  audioLevels,
  onToggle,
}: MicButtonProps) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <Chip
          shape='round'
          iconOnly
          active={isListening}
          aria-pressed={isListening}
          aria-label='Voice input'
          onClick={onToggle}
          leftAdornment={
            <span className='relative flex size-4 items-center justify-center text-[var(--text-icon)]'>
              <span
                className={cn(
                  'absolute inset-0 flex items-center justify-center transition-[opacity,filter,scale] duration-300 ease-in-out motion-reduce:transition-none',
                  isListening
                    ? 'scale-100 opacity-100 blur-none'
                    : 'scale-[0.25] opacity-0 blur-[4px]'
                )}
              >
                <VoiceWaveform audioLevels={audioLevels} isListening={isListening} />
              </span>
              <Mic
                className={cn(
                  'size-4 transition-[opacity,filter,scale] duration-300 ease-in-out motion-reduce:transition-none',
                  isListening
                    ? 'scale-[0.25] opacity-0 blur-[4px]'
                    : 'scale-100 opacity-100 blur-none'
                )}
              />
            </span>
          }
        />
      </Tooltip.Trigger>
      <Tooltip.Content>{isListening ? 'Stop listening' : 'Voice input'}</Tooltip.Content>
    </Tooltip.Root>
  )
})
