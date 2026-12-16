import type { ComponentType, ReactNode } from 'react'
import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { DirectorySubject } from '@/app/(product)/_components/resource-directory/resource-directory'

interface ProviderHeadingProps {
  name: string
  description: string
  providerId?: string
  icon?: ComponentType<{ className?: string }>
  /** Buttons on the row's right, most destructive first (L451–453). */
  actions?: ReactNode
}

/** An app's or credential's subject row (docs/platform-brief.md L407, L431): its mark, name and description. */
export function ProviderHeading({
  name,
  description,
  providerId,
  icon,
  actions,
}: ProviderHeadingProps) {
  return (
    <DirectorySubject
      leading={<BrandMark providerId={providerId} icon={icon} />}
      title={name}
      detail={description}
      actions={actions}
    />
  )
}
