'use client'

import type { ComponentProps } from 'react'
import { Avatar, AvatarFallback, AvatarImage } from '@sim/emcn'
import { getUserColor } from '@/lib/workspaces/colors'

interface UserAvatarProps extends Omit<ComponentProps<'span'>, 'children'> {
  userId: string
  name?: string
  image?: string | null
  size?: 'xs' | 'sm' | 'md'
}

/**
 * A workspace member as they appear across the product: their profile photo, falling back to their
 * initial on the color presence and cursors give them, so a person looks the same everywhere.
 * Announced by the person's name whether or not the photo loads, and spreads the rest onto the
 * avatar so it works as a tooltip or popover trigger.
 */
export function UserAvatar({ userId, name, image, size = 'xs', ...props }: UserAvatarProps) {
  return (
    <Avatar size={size} role='img' aria-label={name ?? 'User'} {...props}>
      {image && <AvatarImage src={image} alt='' referrerPolicy='no-referrer' />}
      <AvatarFallback
        style={{ background: getUserColor(userId) }}
        className='border-0 font-semibold text-white'
      >
        {name ? name.charAt(0).toUpperCase() : '?'}
      </AvatarFallback>
    </Avatar>
  )
}
