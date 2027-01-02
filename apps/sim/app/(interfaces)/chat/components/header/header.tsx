import Image from 'next/image'
import { PublicPageHeader, PublicPageLogo, PublicPageTitle } from '@/components/public-page'

interface ChatHeaderProps {
  title: string
  /** The owner's image or logo, when they set one. */
  imageUrl?: string
}

/**
 * The chat is its owner's page: their logo and the chat's name lead, and the Sim mark trails at
 * the end, muted.
 */
export function ChatHeader({ title, imageUrl }: ChatHeaderProps) {
  return (
    <PublicPageHeader actions={<PublicPageLogo tone='brand-muted' />}>
      <PublicPageTitle
        title={title}
        image={
          imageUrl ? (
            <Image
              src={imageUrl}
              alt=''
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
