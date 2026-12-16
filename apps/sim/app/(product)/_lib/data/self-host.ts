import { SITE_URL } from '@/lib/core/utils/urls'

/**
 * Chat keys are issued by the managed service, not by this deployment. This deployment cannot
 * know the viewer's organization there, so it links the managed service's self-host entry, which
 * opens Sim Chat's API keys in Settings of the organization the viewer lands in.
 */
export const CHAT_KEYS_HREF = `${SITE_URL}/selfhost/settings/chat-keys`
