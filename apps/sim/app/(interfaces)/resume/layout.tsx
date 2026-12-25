import type { ReactNode } from 'react'
import { InterfacesShell } from '@/app/(interfaces)/components'

/**
 * Layout for the resume pages (`/resume/...`): the shared {@link InterfacesShell}
 * (light, logo-only chrome), the frame the auth sign-in pages use.
 */
export default function ResumeLayout({ children }: { children: ReactNode }) {
  return <InterfacesShell>{children}</InterfacesShell>
}
