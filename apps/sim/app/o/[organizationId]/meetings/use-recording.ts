import { useEffect, useState } from 'react'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import { getMeetingRecorder } from '@/lib/desktop/meetings'

const SECOND_MS = 1_000

/**
 * The meeting this Mac is recording, or the last one it recorded; null when there is none or this
 * is no such Mac, and undefined until that is known.
 */
export function useRecording(): DesktopMeetingRecording | null | undefined {
  const [recording, setRecording] = useState<DesktopMeetingRecording | null>()

  useEffect(() => {
    const recorder = getMeetingRecorder()
    if (!recorder) {
      setRecording(null)
      return
    }
    let told = false
    let disposed = false
    const unsubscribe = recorder.onRecording((next) => {
      told = true
      setRecording(next)
    })
    // What is sent meanwhile is newer than the answer.
    void recorder.getRecording().then((current) => {
      if (!told && !disposed) setRecording(current)
    })
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])

  const resumableUntil = recording?.resumableUntil
  useEffect(() => {
    if (!resumableUntil) return
    const timer = setTimeout(
      () => setRecording((current) => current && { ...current, resumableUntil: null }),
      Math.max(0, Date.parse(resumableUntil) - Date.now())
    )
    return () => clearTimeout(timer)
  }, [resumableUntil])

  return recording
}

/** How far into the meeting it is, which goes on counting through a pause. */
export function useElapsed({ phase, elapsedMs }: DesktopMeetingRecording): number {
  const counting = phase === 'recording' || phase === 'paused'
  const [anchor, setAnchor] = useState({ elapsedMs, at: 0 })
  const [now, setNow] = useState(0)

  useEffect(() => {
    const at = performance.now()
    setAnchor({ elapsedMs, at })
    setNow(at)
    if (!counting) return
    const timer = setInterval(() => setNow(performance.now()), SECOND_MS)
    return () => clearInterval(timer)
  }, [elapsedMs, counting])

  return anchor.elapsedMs + (now - anchor.at)
}
