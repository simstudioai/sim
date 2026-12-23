'use client'

import { AuthButton, AuthLinkButton } from '@sim/auth-ui'

/**
 * The root 404's actions, the same pair the workspace and organization 404s offer. Return home is
 * a document navigation: `/` is served outside the app router, by the proxy or the public website.
 */
export function NotFoundActions() {
  return (
    <>
      <AuthButton onClick={() => window.history.back()}>Back</AuthButton>
      <AuthLinkButton variant='primary' href='/'>
        Return home
      </AuthLinkButton>
    </>
  )
}
