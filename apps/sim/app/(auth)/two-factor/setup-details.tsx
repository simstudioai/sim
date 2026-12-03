'use client'

import { useState } from 'react'
import { AuthReadonlyInput } from '@sim/auth-ui'
import { readTotpSecret, type TwoFactorEnrollment, TwoFactorQrCode } from '@/components/two-factor'
import { AuthTextLink } from '@/app/(auth)/components'

interface SetupDetailsProps {
  enrollment: TwoFactorEnrollment
}

/** The QR code, setup key and backup codes for a required enrollment, in the Auth look. */
export function SetupDetails({ enrollment }: SetupDetailsProps) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const secret = readTotpSecret(enrollment.totpURI)

  const copyBackupCodes = async () => {
    try {
      await navigator.clipboard.writeText(enrollment.backupCodes.join('\n'))
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <div className='au:space-y-[var(--auth-group-gap)]'>
      <div className='au:flex au:justify-center'>
        <TwoFactorQrCode
          uri={enrollment.totpURI}
          className='au:size-[176px] au:rounded-lg au:border au:border-[var(--auth-border)]'
        />
      </div>

      {secret && <AuthReadonlyInput value={secret} label='Setup key' />}

      <div className='au:space-y-2'>
        <div className='au:flex au:items-center au:justify-between au:gap-2'>
          <span className='au:text-[var(--auth-primary)] au:text-body'>Backup codes</span>
          <AuthTextLink onClick={() => void copyBackupCodes()} className='au:text-caption'>
            {copyStatus === 'copied' ? 'Copied' : 'Copy all'}
          </AuthTextLink>
        </div>
        <ul className='au:grid au:grid-cols-2 au:gap-x-4 au:gap-y-1 au:rounded-lg au:border au:border-[var(--auth-border)] au:px-3 au:py-2 au:font-mono au:text-[var(--auth-primary)] au:text-caption'>
          {enrollment.backupCodes.map((backupCode) => (
            <li key={backupCode}>{backupCode}</li>
          ))}
        </ul>
        <p role='status' className='au:text-[var(--auth-secondary)] au:text-caption'>
          {copyStatus === 'failed'
            ? 'Could not copy. Select the codes and copy them manually.'
            : 'Save these somewhere safe. Each one signs you in once if you lose your authenticator app.'}
        </p>
      </div>
    </div>
  )
}
