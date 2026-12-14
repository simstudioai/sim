'use client'

import { useEffect, useId, useState } from 'react'
import { AuthReadonlyInput } from '@sim/emcn-auth/input'
import {
  BACKUP_CODES_HINT,
  readTotpSecret,
  type TwoFactorEnrollment,
} from '@/components/two-factor'
import { TwoFactorQrCode } from '@/components/two-factor/qr-code'
import { AuthTextLink } from '@/app/(auth)/components'

interface SetupDetailsProps {
  enrollment: TwoFactorEnrollment
}

/** The QR code, setup key and backup codes for a required enrollment, in the Auth look. */
export function SetupDetails({ enrollment }: SetupDetailsProps) {
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const labelId = useId()
  const secret = readTotpSecret(enrollment.totpURI)

  useEffect(() => {
    if (copyStatus !== 'copied') return
    const timer = setTimeout(() => setCopyStatus('idle'), 2000)
    return () => clearTimeout(timer)
  }, [copyStatus])

  const copyBackupCodes = async () => {
    try {
      await navigator.clipboard.writeText(enrollment.backupCodes.join('\n'))
      setCopyStatus('copied')
    } catch {
      setCopyStatus('failed')
    }
  }

  return (
    <div className='au:flex au:flex-col au:gap-[var(--auth-group-gap)]'>
      <div className='au:flex au:justify-center'>
        <TwoFactorQrCode
          uri={enrollment.totpURI}
          className='au:size-[176px] au:rounded-lg au:border au:border-[var(--auth-border)]'
        />
      </div>

      {secret && <AuthReadonlyInput value={secret} label='Setup key' copyLabel='Copy setup key' />}

      <div className='au:flex au:flex-col au:gap-2'>
        <div className='au:flex au:items-center au:justify-between au:gap-2'>
          <span id={labelId} className='au:text-[var(--auth-primary)] au:text-control'>
            Backup codes
          </span>
          <AuthTextLink onClick={() => void copyBackupCodes()} className='au:text-caption'>
            Copy all
          </AuthTextLink>
        </div>
        {/* The frame is a div: the Auth root resets list padding outside the utilities layer. */}
        <div className='au:rounded-lg au:border au:border-[var(--auth-border)] au:px-3 au:py-2'>
          <ul
            aria-labelledby={labelId}
            className='au:grid au:grid-cols-2 au:gap-x-4 au:gap-y-1 au:font-mono au:text-[var(--auth-primary)] au:text-caption'
          >
            {enrollment.backupCodes.map((backupCode) => (
              <li key={backupCode}>{backupCode}</li>
            ))}
          </ul>
        </div>
        <p className='au:text-[var(--auth-secondary)] au:text-caption'>{BACKUP_CODES_HINT}</p>
        <p role='status' className='au:text-[var(--auth-secondary)] au:text-caption'>
          {copyStatus === 'copied'
            ? 'Copied'
            : copyStatus === 'failed'
              ? 'Failed to copy. Select the codes and copy them manually.'
              : null}
        </p>
      </div>
    </div>
  )
}
