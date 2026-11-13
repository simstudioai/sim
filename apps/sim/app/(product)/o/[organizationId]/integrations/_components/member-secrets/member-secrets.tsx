import { Button } from '@sim/emcn/button'
import { ConnectionPrompt } from '@sim/emcn-platform/connection-prompt'
import type { GenericSecrets } from '@/app/(product)/_lib/shared/integrations'

interface MemberSecretsProps {
  source: GenericSecrets
  /** The personal editor, for a source each member keeps their own secrets in. */
  editorHref: string
}

export function MemberSecrets({ source, editorHref }: MemberSecretsProps) {
  if (source.mode === 'member')
    return (
      <Button width='full' href={editorHref}>
        Manage secrets
      </Button>
    )
  return (
    <ConnectionPrompt
      title='Your organization’s administrators manage these credentials.'
      setupGuideUrl={source.setupGuideUrl}
      options={[]}
    />
  )
}
