import { useEffect, useRef, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { createRoot } from 'react-dom/client'
import styles from '@/renderer/meeting-pill/meeting-pill.module.css'
import { initializeShellPage } from '@/renderer/shell'
import type { PillApi, PillView } from '@/shared/meeting-pill'
import '@/renderer/shell.css'

const pill = (window as Window & { simPill?: PillApi }).simPill
const SECOND_MS = 1_000

/** Time into the meeting: "4:07", or "1:04:07" past the first hour. */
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
  return <span className={styles.elapsed}>{formatElapsed(fromMs + now - started)}</span>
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

/**
 * The recording pill Sim Desktop floats while its meeting window is hidden: how long the meeting has
 * run, Pause or Resume, Open (marked when an answer came), Stop, and what the recording has to say.
 * It composes EMCN's Button and follows Sim's theme like the app's other windows.
 */
function Pill({ api, initialView }: PillProps) {
  const [view, setView] = useState(initialView)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => api.onView(setView), [api])
  useEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      api.resize(Math.ceil(width), Math.ceil(height))
    }
    // The window stays hidden until it is measured, and hidden pages observe nothing.
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [api])

  if (!view) return null
  const { phase, canResume, message, hasAnswer } = view
  const isLive = phase === 'recording' || phase === 'paused'
  return (
    <div ref={root} className={styles.pill} data-window-drag=''>
      <div className={styles.row}>
        <span className={styles.state}>
          <span className={styles.dot} data-recording={phase === 'recording' || undefined} />
          {phase === 'recording' ? (
            <Elapsed key={view.elapsedMs} fromMs={view.elapsedMs} />
          ) : (
            <span>{LABELS[phase]}</span>
          )}
        </span>
        {phase === 'recording' && <Button onClick={() => api.send('pause')}>Pause</Button>}
        {(phase === 'paused' || (phase === 'stopped' && canResume)) && (
          <Button onClick={() => api.send('resume')}>Resume</Button>
        )}
        <Button
          aria-label={hasAnswer ? 'Open, new answer' : 'Open'}
          indicator={hasAnswer ? 'unread' : undefined}
          onClick={() => api.send('open')}
        >
          Open
        </Button>
        {isLive && (
          <Button variant='primary' onClick={() => api.send('stop')}>
            Stop
          </Button>
        )}
        <span className={styles.hide}>
          <Button label='Hide' iconLeft='I105' onClick={() => api.send('dismiss')} />
        </span>
      </div>
      {message && (
        <div role='status' className={styles.message}>
          <span className={styles.text}>{message.text}</span>
          {message.action && (
            <Button
              size='sm'
              onClick={() => message.action && api.send(message.action.command)}
            >
              {message.action.label}
            </Button>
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
