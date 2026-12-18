import type { IntegrationCatalogEntry } from '@/app/(product)/_lib/integrations/catalog-model'
import type { AppSummary } from '@/app/(product)/_lib/integrations/connect-model'
import type { CredentialConnection } from '@/app/(product)/_lib/integrations/credential-model'

/**
 * What the viewer may do with an app in one workspace, as the workspace's integration access policy
 * decides it: `available` connects, `unconfigured` is listed but this deployment cannot connect it,
 * and `restricted` is one the permission group withholds but the viewer may request access to. An
 * app the policy denies outright is not listed at all.
 */
type WorkspaceAppAccess = 'available' | 'unconfigured' | 'restricted'

/** One connection method the deployment can complete, in the catalog's projection. */
export type WorkspaceAppConnection = Pick<
  CredentialConnection,
  'id' | 'kind' | 'label' | 'providerId' | 'setup' | 'requiredScopes' | 'oauthServiceId'
> & {
  /** The Atlassian product an Atlassian service account connects for this app. */
  atlassianProduct?: 'jira' | 'confluence'
}

/** Why an app the deployment has not configured cannot be connected. */
export const UNCONFIGURED_APP_REASON = 'Unavailable in this deployment. Contact your admin.'

/** The connection that adds a GitLab personal access token, the one personal token form. */
export const GITLAB_TOKEN_CONNECTION = 'gitlab-personal-token'

/** Connection fields that hold the immutable host or environment a credential connects to. */
const INSTANCE_FIELDS: ReadonlySet<string> = new Set(['domain', 'dataverseEnvironmentUrl'])

/** An app of a workspace's Integrations directory: catalog metadata and the viewer's verdict. */
export interface WorkspaceApp {
  id: string
  /** The block type the access policy judges and an access request names. */
  type: string
  /** The legacy workspace page's URL segment, which older links still name. */
  slug: string
  name: string
  description: string
  category: string
  docsUrl: string
  access: WorkspaceAppAccess
  /** Every provider id a credential for this app can carry, connectable here or not. */
  credentialProviders: readonly string[]
  /** The methods that can add a credential now; empty when none can. */
  connections: readonly WorkspaceAppConnection[]
  /** What each credential provider's immutable host or environment is called, by provider id. */
  instanceLabels: Readonly<Record<string, string>>
}

/** What the detail page adds for the one app it shows. */
export interface WorkspaceAppDetail extends WorkspaceApp {
  example: string
  /** Suggested skills a workspace can add for this app. */
  skills: IntegrationCatalogEntry['skills']
  /** Agent templates whose prompt opens in Chat. */
  templates: IntegrationCatalogEntry['templates']
}

/** The verdicts one catalog projection reads, already resolved for the viewer and workspace. */
export interface WorkspaceAppVerdicts {
  /** The integration access verdict for a block type, as `resolveIntegrationAccess` answers it. */
  access: (blockType: string) => 'available' | 'unconfigured' | 'requestable' | 'denied'
  /** Whether the deployment can complete an OAuth provider's sign-in. */
  oauthAvailable: (providerId: string) => boolean
  /** Whether the viewer's permission group lets them connect their own account or token. */
  personalCredentialsAllowed: boolean
}

const ATLASSIAN_SERVICE_ACCOUNT_PROVIDER = 'atlassian-service-account'

/** The connection kinds this page can add a credential with; the rest list but cannot connect. */
const CONNECTABLE_KINDS: ReadonlySet<CredentialConnection['kind']> = new Set([
  'oauth',
  'service_account',
  'personal_token',
])

/**
 * Projects a catalog entry for a workspace's directory, or `null` when the viewer may not see it.
 * A denied app is hidden, as pickers hide it; a requestable one lists as `restricted` and an
 * unconfigured one lists, neither with a way to connect.
 */
export function projectWorkspaceApp(
  entry: IntegrationCatalogEntry,
  verdicts: WorkspaceAppVerdicts
): WorkspaceApp | null {
  const answer = verdicts.access(entry.type)
  if (answer === 'denied') return null
  const verdict: WorkspaceAppAccess = answer === 'requestable' ? 'restricted' : answer
  const connections =
    verdict === 'available'
      ? entry.connections.filter(
          (connection) =>
            CONNECTABLE_KINDS.has(connection.kind) &&
            (verdicts.personalCredentialsAllowed ||
              (connection.kind !== 'oauth' && connection.kind !== 'personal_token')) &&
            (connection.kind !== 'oauth' || verdicts.oauthAvailable(connection.providerId))
        )
      : []
  return {
    id: entry.id,
    type: entry.type,
    slug: entry.slug,
    name: entry.name,
    description: entry.description,
    category: entry.category,
    docsUrl: entry.docsUrl,
    access: verdict,
    credentialProviders: [...new Set(entry.connections.map((connection) => connection.providerId))],
    connections: connections.map(
      ({ id, kind, label, providerId, setup, requiredScopes, oauthServiceId }) => ({
        id,
        kind,
        label,
        providerId,
        setup,
        requiredScopes,
        ...(oauthServiceId ? { oauthServiceId } : {}),
        ...(providerId === ATLASSIAN_SERVICE_ACCOUNT_PROVIDER
          ? { atlassianProduct: entry.type.startsWith('confluence') ? 'confluence' : 'jira' }
          : {}),
      })
    ),
    instanceLabels: Object.fromEntries(
      entry.connections.flatMap((connection) => {
        const field = connection.fields.find((item) => INSTANCE_FIELDS.has(item.id))
        return field ? [[connection.providerId, field.label]] : []
      })
    ),
  }
}

/**
 * The app a URL segment names: its id, or the slug that legacy links and a member integration's
 * segment (`google-docs` for `google_docs`) carry.
 */
export function findWorkspaceApp<T extends Pick<WorkspaceApp, 'id' | 'slug'>>(
  apps: readonly T[],
  segment: string
): T | undefined {
  return apps.find((app) => app.id === segment || app.slug === segment)
}

/** A workspace credential as the directory reads it. */
interface WorkspaceConnectedCredential {
  id: string
  type: string
  providerId: string | null
  displayName: string
  description: string | null
  /** The immutable host a GitLab personal token connects to. */
  instanceUrl?: string
  /** A workspace secret's name, which its blocks reference. */
  envKey?: string | null
}

/** Credential kinds an app's connections add, which carry the connection's provider. */
const APP_CREDENTIAL_TYPES: ReadonlySet<string> = new Set([
  'oauth',
  'service_account',
  'personal_token',
])

/** What every secret an app keeps is named after: its id in capitals and an underscore. */
export function appSecretPrefix(appId: string) {
  return `${appId.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_`
}

/** The name an app's API key is saved under unless the viewer changes it: `ONEPASSWORD_API_KEY`. */
export function appSecretName(appId: string) {
  return `${appSecretPrefix(appId)}API_KEY`
}

/**
 * Whether an app keeps its API key as a workspace secret: one the viewer may use that the catalog
 * lists no connection for, such as 1Password.
 */
export function takesAppSecret(app: Pick<WorkspaceApp, 'access' | 'credentialProviders'>) {
  return app.access === 'available' && app.credentialProviders.length === 0
}

/**
 * Whether a workspace secret is one of an app's API keys. An app the catalog lists no connection
 * for keeps its key as a workspace secret, and the credential create stores no provider on a
 * secret, so the secret's name ties it to the app: it starts with the app's id in capitals and an
 * underscore (`ONEPASSWORD_` for 1Password). An app with a connection lists only its connections'
 * credentials.
 */
export function isAppSecret(
  app: Pick<WorkspaceApp, 'id' | 'credentialProviders'>,
  credential: Pick<WorkspaceConnectedCredential, 'type' | 'envKey'>
) {
  return (
    app.credentialProviders.length === 0 &&
    credential.type === 'env_workspace' &&
    Boolean(credential.envKey?.startsWith(appSecretPrefix(app.id)))
  )
}

/**
 * The credentials an app lists: those whose provider the app's connections name, or, for an app
 * with no connection, the workspace secrets named for it.
 */
export function appCredentials<T extends WorkspaceConnectedCredential>(
  app: Pick<WorkspaceApp, 'id' | 'credentialProviders'>,
  credentials: readonly T[]
): T[] {
  return credentials.filter((credential) =>
    APP_CREDENTIAL_TYPES.has(credential.type)
      ? credential.providerId !== null && app.credentialProviders.includes(credential.providerId)
      : isAppSecret(app, credential)
  )
}

/** Credential kinds that hold a pasted secret, which the Credentials tab lists beside the secrets. */
const PASTED_SECRET_TYPES: ReadonlySet<string> = new Set(['service_account', 'personal_token'])

/**
 * A pasted-secret credential (a service account or a personal token) as the Credentials tab lists
 * it, opening under `app`; `null` for any other kind. A personal token is the viewer's own.
 */
export function pastedSecretSummary(
  credential: Pick<WorkspaceConnectedCredential, 'id' | 'type' | 'displayName' | 'description'>,
  app: Pick<WorkspaceApp, 'id' | 'name' | 'category'>,
  href: string
): AppSummary | null {
  if (!PASTED_SECRET_TYPES.has(credential.type)) return null
  return {
    id: credential.id,
    providerId: app.id,
    href,
    name: credential.displayName,
    description: credential.description || app.name,
    category: app.category,
    connected: true,
    scope: credential.type === 'personal_token' ? 'personal' : 'shared',
  }
}
