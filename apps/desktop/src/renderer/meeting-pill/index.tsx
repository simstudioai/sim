import { useEffect, useRef, useState } from 'react'
import { isLivePhase } from '@sim/desktop-bridge'
import { Chip, cn } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import { formatElapsed } from '@sim/utils/formatting'
import { createRoot } from 'react-dom/client'
import { cardDrawsShadow, cardRoom, initializeShellPage, mountCard } from '@/renderer/shell'
import type { PillApi, PillMessage, PillView } from '@/shared/meeting-pill'
import '@/renderer/shell.css'

const pill = (window as Window & { simPill?: PillApi }).simPill
const SECOND_MS = 1_000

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

type RecordingView = Extract<PillView, { kind: 'recording' }>

const LABELS: Record<Exclude<RecordingView['phase'], 'recording'>, string> = {
  paused: 'Paused',
  saving: 'Saving transcript',
  stopped: 'Stopped',
}

interface OfferProps {
  api: PillApi
  message: PillMessage
}

/** Asks whether to record, and stays until the person answers. */
function Offer({ api, message }: OfferProps) {
  return (
    <div className='flex flex-col gap-1.5'>
      <span role='status' className='max-w-[320px] px-2 pt-1 text-[var(--text-body)]'>
        {message.text}
      </span>
      <div className='flex gap-1'>
        {message.actions.map(({ command, label }) => (
          <Chip
            key={command}
            variant={command === 'record' ? 'primary' : undefined}
            onClick={() => api.send(command)}
          >
            {label}
          </Chip>
        ))}
      </div>
    </div>
  )
}

interface RecordingProps {
  api: PillApi
  view: RecordingView
}

function Recording({ api, view }: RecordingProps) {
  const { phase, canResume, message, hasAnswer } = view
  return (
    <>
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
          aria-label={hasAnswer ? 'Open recording, new answer' : 'Open recording'}
          rightAdornment={
            hasAnswer ? <span className='size-2 rounded-full bg-[var(--brand-blue)]' /> : undefined
          }
          onClick={() => api.send('open')}
        >
          Open recording
        </Chip>
        {isLivePhase(phase) && (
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
          {message.actions.length > 0 && (
            <div className='flex shrink-0 gap-1'>
              {message.actions.map(({ command, label }) => (
                <Chip key={command} onClick={() => api.send(command)}>
                  {label}
                </Chip>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  )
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
  return (
    <div
      ref={root}
      className={cn(
        'w-max max-w-[420px] rounded-xl border border-[var(--border)] bg-[var(--bg)] p-1.5 text-sm [-webkit-app-region:drag] [&_button]:[-webkit-app-region:no-drag]',
        cardDrawsShadow && 'shadow-medium'
      )}
    >
      {view.kind === 'offer' ? (
        <Offer api={api} message={view.message} />
      ) : (
        <Recording api={api} view={view} />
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
