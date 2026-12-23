import type { ReactNode } from 'react'
import Image from 'next/image'
import { PublicPageHeader, PublicPageLogo, PublicPageTitle } from '@/components/public-page'

interface ChatHeaderProps {
  chatConfig: {
    title?: string
    customizations?: {
      headerText?: string
      logoUrl?: string
      imageUrl?: string
    }
  } | null
  /** The GitHub link, rendered on the server. */
  githubStars?: ReactNode
}

/**
 * A deployer's own logo takes the logo slot and the Sim wordmark trails at the end, muted;
 * without one, the Sim wordmark leads as on every other public page.
 */
export function ChatHeader({ chatConfig, githubStars }: ChatHeaderProps) {
  const customImage = chatConfig?.customizations?.imageUrl || chatConfig?.customizations?.logoUrl
  const title = chatConfig?.customizations?.headerText || chatConfig?.title || 'Chat'

  return (
    <PublicPageHeader
      actions={
        <>
          {githubStars}
          {customImage && <PublicPageLogo tone='brand-muted' />}
        </>
      }
    >
      {!customImage && <PublicPageLogo />}
      <PublicPageTitle
        title={title}
        image={
          customImage ? (
            <Image
              src={customImage}
              alt={`${chatConfig?.title || 'Chat'} logo`}
              width={24}
              height={24}
              unoptimized
              className='size-6 shrink-0 rounded-md object-cover'
            />
          ) : null
        }
      />
    </PublicPageHeader>
  )
}
