'use client'

import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MENU_STYLES,
} from '@sim/emcn'
import { toastError } from '@/lib/api/client/error-toast'
import type { Meeting } from '@/lib/api/contracts/meetings'
import { useSession } from '@/lib/auth/client'
import { MEETING_SPEAKER_NAME_MAX_LENGTH } from '@/lib/meetings/constants'
import { SearchHighlight } from '@/app/workspace/[workspaceId]/components/search-highlight/search-highlight'
import { useNameMeetingSpeaker } from '@/hooks/queries/meetings'

type SpeakerMeeting = Pick<Meeting, 'id' | 'attendees' | 'speakers'>

interface SpeakerNameMenuProps {
  organizationId: string
  meeting: SpeakerMeeting
  /** The voice, as speech-to-text numbered it. */
  label: string
  /** What the transcript calls it now. */
  name: string
  /** A search to highlight in the name. */
  search?: string
}

/** A voice's name, which the meeting's owner can change to someone invited or to any name. */
export function SpeakerNameMenu({
  organizationId,
  meeting,
  label,
  name,
  search,
}: SpeakerNameMenuProps) {
  const [open, setOpen] = useState(false)
  const nameSpeaker = useNameMeetingSpeaker(organizationId, meeting.id)
  const save = (next: string | null) => {
    if (nameSpeaker.isPending) return
    nameSpeaker.mutate(
      { label, name: next },
      {
        onSuccess: () => setOpen(false),
        onError: (error) => toastError("Couldn't name speaker", error),
      }
    )
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant='ghost'
          className='h-auto max-w-full justify-start p-0 text-left text-caption leading-5 break-words text-[var(--text-muted)] focus-visible:underline'
        >
          {search ? <SearchHighlight text={name} searchQuery={search} /> : name}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align='start'>
        <SpeakerNameOptions
          meeting={meeting}
          label={label}
          name={name}
          saving={nameSpeaker.isPending}
          onSave={save}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface SpeakerNameOptionsProps {
  meeting: SpeakerMeeting
  label: string
  name: string
  saving: boolean
  onSave: (name: string | null) => void
}

/** Mounted only while the menu is open, so each opening starts with an empty field. */
function SpeakerNameOptions({ meeting, label, name, saving, onSave }: SpeakerNameOptionsProps) {
  const { data: session } = useSession()
  const inputRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState('')

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  // The owner's own voice is on their microphone, never this track.
  const ownAddress = session?.user?.email.toLowerCase()
  const invited = [
    ...new Set(
      meeting.attendees.flatMap((attendee) =>
        attendee.name && attendee.email.toLowerCase() !== ownAddress ? [attendee.name] : []
      )
    ),
  ]
  const named = meeting.speakers.some(
    (speaker) => speaker.label === label && speaker.source === 'owner'
  )

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Letters typed here are a name, not a jump to the menu row they start; Escape still closes it.
    if (event.key !== 'Escape') event.stopPropagation()
    // Still choosing among an input method's candidates, which Enter and the arrows belong to.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter') {
      event.preventDefault()
      const typed = draft.trim()
      if (typed) onSave(typed)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      event.currentTarget
        .closest('[role="menu"]')
        ?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')
        ?.focus()
    }
  }

  const choose = (event: Event, next: string | null) => {
    // The menu stays open until the name is saved, so a failure is seen where it was chosen.
    event.preventDefault()
    onSave(next)
  }

  return (
    <>
      <DropdownMenuLabel>{label}</DropdownMenuLabel>
      <div className={MENU_STYLES.search}>
        <input
          ref={inputRef}
          value={draft}
          maxLength={MEETING_SPEAKER_NAME_MAX_LENGTH}
          aria-label={`Name ${label}`}
          className={MENU_STYLES.searchInput}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      {invited.map((person) => (
        <DropdownMenuItem
          key={person}
          active={person === name}
          disabled={saving}
          onSelect={(event) => choose(event, person)}
        >
          {person}
        </DropdownMenuItem>
      ))}
      {named && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={saving} onSelect={(event) => choose(event, null)}>
            Reset name
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}
