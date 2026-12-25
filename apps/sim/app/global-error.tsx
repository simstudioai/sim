'use client'

import { AuthButton, AuthStatusContent } from '@sim/auth-ui'
import { AuthShell } from '@/app/(auth)/components'
import { geist, geistMono } from '@/app/_styles/fonts/geist/geist'
import { useReportBoundaryError } from '@/hooks/use-report-boundary-error'
import '@/app/_styles/globals.css'

interface GlobalErrorProps {
  error: Error & { digest?: string }
  reset: () => void
}

export default function GlobalError({ error, reset }: GlobalErrorProps) {
  useReportBoundaryError({ error, boundary: 'GlobalError' })

  return (
    <html lang='en' className='light'>
      <body className={`${geist.variable} ${geistMono.variable} font-sans`}>
        <AuthShell>
          <AuthStatusContent title='Something went wrong'>
            <AuthButton variant='primary' onClick={reset}>
              Try again
            </AuthButton>
          </AuthStatusContent>
        </AuthShell>
      </body>
    </html>
  )
}
