import { useEffect, useRef, useState } from 'react'
import { Chip, cn } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { createRoot } from 'react-dom/client'
import { cardDrawsShadow, cardRoom, initializeShellPage, mountCard } from '@/renderer/shell'
import type { PillApi, PillView } from '@/shared/meeting-pill'
import '@/renderer/shell.css'

const pill = (window as Window & { simPill?: PillApi }).simPill
const SECOND_MS = 1_000

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / SECOND_MS))
  const pad = (value: number) => String(value).padStart(2, '0')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}`
    : `${minutes}:${pad(seconds % 60)}`
}

interface ElapsedProps {
  /** The time so far, when this was first drawn. */
  fromMs: number
}

function Elapsed({ fromMs }: ElapsedProps) {
  const [started] = useState(() => performance.now())
  const [now, setNow] = useState(started)
  useEffect(() => {
    const timer = setInterval(() => setNow(performance.now()), SECOND_MS)
    return () => clearInterval(timer)
  }, [])
  return (
    <span className='text-[var(--text-body)] tabular-nums'>
      {formatElapsed(fromMs + now - started)}
    </span>
  )
}

const LABELS: Record<Exclude<PillView['phase'], 'recording'>, string> = {
  paused: 'Paused',
  saving: 'Saving',
  stopped: 'Stopped',
}

interface PillProps {
  api: PillApi
  initialView: PillView | null
}

function Pill({ api, initialView }: PillProps) {
  const [view, setView] = useState(initialView)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => api.onView(setView), [api])
  useEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      api.resize(Math.ceil(width + cardRoom.width), Math.ceil(height + cardRoom.height))
    }
    // The window stays hidden until it is measured, and hidden pages observe nothing.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const stopCard = mountCard(element)
    return () => {
      observer.disconnect()
      stopCard?.()
    }
  }, [api])

  if (!view) return null
  const { phase, canResume, message, hasAnswer } = view
  const isLive = phase === 'recording' || phase === 'paused'
  return (
    <div
      ref={root}
      className={cn(
        'w-max max-w-[420px] rounded-xl border border-[var(--border)] bg-[var(--bg)] p-1.5 text-sm [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]',
        cardDrawsShadow && 'shadow-medium'
      )}
    >
      <div className='flex items-center gap-1'>
        <div className='flex items-center gap-2 px-2'>
          <span
            className={cn(
              'size-2 rounded-full',
              phase === 'recording' ? 'bg-[var(--text-error)]' : 'bg-[var(--text-muted)]'
            )}
          />
          {phase === 'recording' ? (
            <Elapsed key={view.elapsedMs} fromMs={view.elapsedMs} />
          ) : (
            // A message below already says what became of the recording.
            !message && <span className='text-[var(--text-body)]'>{LABELS[phase]}</span>
          )}
        </div>
        {phase === 'recording' && <Chip onClick={() => api.send('pause')}>Pause</Chip>}
        {(phase === 'paused' || (phase === 'stopped' && canResume)) && (
          <Chip onClick={() => api.send('resume')}>Resume</Chip>
        )}
        <Chip
          aria-label={hasAnswer ? 'Open, new answer' : 'Open'}
          rightAdornment={
            hasAnswer ? <span className='size-2 rounded-full bg-[var(--brand-blue)]' /> : undefined
          }
          onClick={() => api.send('open')}
        >
          Open
        </Chip>
        {isLive && (
          <Chip variant='primary' onClick={() => api.send('stop')}>
            Stop
          </Chip>
        )}
        <Chip
          className='ml-auto'
          aria-label='Hide'
          leftIcon={X}
          onClick={() => api.send('dismiss')}
        />
      </div>
      {message && (
        <div
          role='status'
          className='flex items-center justify-between gap-2 px-2 pt-1 text-[var(--text-secondary)]'
        >
          <span className='max-w-[320px]'>{message.text}</span>
          {message.action && (
            <Chip
              className='shrink-0'
              onClick={() => message.action && api.send(message.action.command)}
            >
              {message.action.label}
            </Chip>
          )}
        </div>
      )}
    </div>
  )
}

const container = document.getElementById('root')
if (!container || !pill) throw new Error('Pill host is unavailable')
document.documentElement.style.background = 'transparent'
document.body.style.background = 'transparent'
void Promise.all([initializeShellPage(), pill.getView()]).then(([, initialView]) => {
  createRoot(container).render(<Pill api={pill} initialView={initialView} />)
})
