'use client'

import { Chip, StatusPageContent } from '@sim/emcn'
import { LogoShell } from '@/components/logo-shell'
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
        <LogoShell center>
          <StatusPageContent
            title='Something went wrong'
            description='An unexpected error occurred.'
          >
            <Chip variant='primary' onClick={reset}>
              Try again
            </Chip>
          </StatusPageContent>
        </LogoShell>
      </body>
    </html>
  )
}
