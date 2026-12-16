'use client'

import { ChipLink } from '@sim/emcn-legacy'

/** A document navigation: `/` is served outside the app router, by the proxy or the public website. */
export function ReturnHomeLink() {
  return (
    <ChipLink
      variant='primary'
      href='/'
      prefetch={false}
      onNavigate={(event) => {
        event.preventDefault()
        window.location.assign('/')
      }}
    >
      Return home
    </ChipLink>
  )
}
