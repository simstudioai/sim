import type { ComponentProps, ReactNode } from 'react'
import {
  DirectoryBack,
  DirectoryHeading,
  DirectoryPage,
} from '@/app/(product)/_components/resource-directory/resource-directory'

interface ConnectPageProps {
  /** A detail page's way back. The index has none. */
  back?: Extract<ComponentProps<typeof DirectoryBack>, { href: string }>
  children: ReactNode
}

export function ConnectPage({ back, children }: ConnectPageProps) {
  return (
    <DirectoryPage>
      {back && <DirectoryBack href={back.href} onNavigate={back.onNavigate} />}
      {children}
    </DirectoryPage>
  )
}

interface ConnectHeadingProps {
  /** Actions for a flow the member arrived through, such as returning to Slack. */
  handoff?: ReactNode
}

export function ConnectHeading({ handoff }: ConnectHeadingProps) {
  return (
    <DirectoryHeading
      title='Connect'
      description='Connect your tools, share with your team, and bring everything into Sim.'
    >
      {handoff}
    </DirectoryHeading>
  )
}
