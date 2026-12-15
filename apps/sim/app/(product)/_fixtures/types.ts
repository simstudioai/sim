import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import type { IntegrationCredential } from '@/app/(product)/_lib/integrations/credential-model'

/** An app as the live Connect directory and app page receive it, with its example credentials. */
export interface FixtureApp {
  providerId: string
  name: string
  description: string
  category: string
  docsUrl: string
  credentials: IntegrationCredential[]
}

/** Example Connect data: the apps and the person viewing them. */
export interface FixtureConnect {
  apps: FixtureApp[]
  viewer: IntegrationPerson
}
