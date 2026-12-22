import { BrandMark } from '@/app/(product)/_components/brand-mark/brand-mark'
import { CONNECTOR_META_REGISTRY } from '@/app/(product)/_lib/data/knowledge/connectors'

interface ConnectorMarkProps {
  /** The connector's key in the registry, such as `google_drive`. */
  type: string
}

/** A connector's logo: the design system's own mark, or the registry's where it has none. */
export function ConnectorMark({ type }: ConnectorMarkProps) {
  return (
    <BrandMark providerId={type.replaceAll('-', '_')} icon={CONNECTOR_META_REGISTRY[type]?.icon} />
  )
}
