'use client'

import { useOrganization } from '@/app/(product)/_lib/data/organization'
import { useMothershipChatEvents } from '@/hooks/use-mothership-chat-events'
import { useSeedDeploymentShape } from '@/hooks/use-seed-deployment-shape'

/** The legacy organization provider's chat stream: live list and running state, nothing rendered. */
export function LiveChatEvents() {
  const { organization, deployment, mothershipAvailable, searchAccess } = useOrganization()
  useSeedDeploymentShape(deployment)
  useMothershipChatEvents(
    mothershipAvailable || searchAccess.memberScoped
      ? { organizationId: organization.id }
      : undefined,
    deployment.chatEnabled
  )
  return null
}
