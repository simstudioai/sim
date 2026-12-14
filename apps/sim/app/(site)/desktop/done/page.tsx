import type { Metadata } from 'next'
import { DesktopHandoffShell } from '@/app/(site)/desktop/components/desktop-handoff-shell'

export const metadata: Metadata = {
  title: 'Return to Sim',
  robots: { index: false },
}

const COPY = {
  auth: {
    title: 'You’re signed in',
    description: 'You can close this tab and return to the Sim desktop app.',
  },
  connect: {
    title: 'Connection finished',
    description: 'You can close this tab and return to the Sim desktop app.',
  },
  stale: {
    title: 'This link is no longer active',
    description: 'Return to the Sim desktop app. If it didn’t finish, start again from there.',
  },
} as const

type HandoffKind = keyof typeof COPY

interface DesktopDonePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The end of a desktop handoff, shown in the browser after the app's loopback
 * listener has taken the callback. The loopback redirects here rather than
 * serving its own HTML so this screen uses the real design system instead of a
 * hand-rolled page inlined in the Electron main process.
 *
 * Purely informational — by the time it renders, the handoff has already
 * completed in the app, and the app has focused itself. `stale` is the one
 * exception: the app's listener answered but was not waiting for this tab's
 * state (an outdated or altered link, or a flow past its expiry), so nothing
 * was taken and the user starts again from the app. A newer flow or a restart
 * closes the old listener, so those tabs never reach this page.
 */
export default async function DesktopDonePage({ searchParams }: DesktopDonePageProps) {
  const params = await searchParams
  const kind = params.kind
  const copy = typeof kind === 'string' && kind in COPY ? COPY[kind as HandoffKind] : COPY.auth
  return <DesktopHandoffShell title={copy.title} description={copy.description} />
}
