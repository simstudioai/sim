import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { credentialIcon } from '@/app/(product)/_lib/data/credentials'

interface CredentialMarkProps {
  /** The sign-in or service account provider, such as `google-drive` or `atlassian-service-account`. */
  providerId: string
}

/** The logo of the service an account belongs to; a key several products share takes its vendor's. */
export function CredentialMark({ providerId }: CredentialMarkProps) {
  return <BrandMark providerId={providerId} icon={credentialIcon(providerId)} />
}
