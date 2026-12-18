'use client'

import { useState } from 'react'
import {
  type DesktopMeetingActionResult,
  type DesktopMeetingRecording,
  MEETING_REFUSALS,
} from '@sim/desktop-bridge'
import { ChipConfirmModal, toast } from '@sim/emcn'
import { Mic } from '@sim/emcn/icons'
import { explainNoRecorder, getMeetingRecorder } from '@/lib/desktop/meetings'
import { NO_RECORDER } from '@/app/o/[organizationId]/meetings/recording'
import { useRecording } from '@/app/o/[organizationId]/meetings/use-recording'
import type { ResourceAction } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'
import { useRecordingPolicy } from '@/hooks/queries/meeting-recording'

/** Tells the person why Sim Desktop would not do what they asked, if it would not. */
export function explainRefusal(result: DesktopMeetingActionResult): void {
  const message = result.ok ? undefined : MEETING_REFUSALS[result.reason]
  if (message) toast.error(message)
}

function tellNoRecorder(): void {
  const reason = explainNoRecorder()
  toast.info(NO_RECORDER[reason], {
    action:
      reason === 'browser'
        ? {
            label: 'Download',
            onClick: () => window.location.assign('/api/desktop/update/download'),
          }
        : undefined,
  })
}

/**
 * Recording an organization's meetings on this Mac. `start` must be called straight from a click:
 * Sim Desktop refuses it without one. It reminds people to tell the others itself.
 */
export function useRecordMeeting(organizationId: string) {
  const recording = useRecording()
  const policy = useRecordingPolicy(organizationId)
  const [elsewhere, setElsewhere] = useState(false)
  const [onThisDevice, setOnThisDevice] = useState(false)
  const recorder = getMeetingRecorder()
  const active = recording?.phase === 'recording' || recording?.phase === 'paused'

  const start = async (takeover = false) => {
    if (!recorder) return tellNoRecorder()
    const result = await recorder.start({ organizationId, takeover })
    if (!result.ok && result.reason === 'recording_elsewhere') {
      setOnThisDevice(result.activeMeeting?.onThisDevice ?? false)
      setElsewhere(true)
      return
    }
    setElsewhere(false)
    if (!result.ok && result.reason === 'already_recording') return recorder.openWindow()
    explainRefusal(result)
  }

  const forbidden = policy.data?.canRecord === false
  const action: ResourceAction =
    recorder && active
      ? {
          id: 'record',
          text: 'Open recording',
          icon: Mic,
          onSelect: () => void recorder.openWindow(),
        }
      : {
          id: 'record',
          text: 'Record',
          icon: Mic,
          variant: 'primary',
          disabled: forbidden,
          tooltip: forbidden ? MEETING_REFUSALS.access_removed : undefined,
          onSelect: () => void start(),
        }

  const modal = (
    <ChipConfirmModal
      open={elsewhere}
      onOpenChange={setElsewhere}
      title={
        onThisDevice ? "You're already recording on this Mac" : "You're recording on another Mac"
      }
      text={
        onThisDevice ? 'Starting a new recording ends that one.' : 'Recording here ends that one.'
      }
      confirm={{
        label: onThisDevice ? 'End it and record' : 'Record here',
        variant: 'primary',
        onClick: () => void start(true),
      }}
    />
  )

  return { action, modal, start }
}

/**
 * Goes on recording the meeting this Mac lately stopped, given this Mac's recording of it; null
 * when it cannot. It must be called straight from a click, as {@link useRecordMeeting}'s `start`
 * must.
 */
export function resumeAction(
  ownRecording: DesktopMeetingRecording | null
): (() => Promise<void>) | null {
  const recorder = getMeetingRecorder()
  if (!recorder || !ownRecording || ownRecording.resumableUntil === null) return null
  return async () => explainRefusal(await recorder.resume())
}
