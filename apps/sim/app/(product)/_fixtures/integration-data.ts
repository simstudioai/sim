import 'server-only'
import type { Scenario } from '@/app/(product)/_fixtures'
import ninaPhoto from '@/app/(product)/_fixtures/media/attendee-1.jpg'
import alexPhoto from '@/app/(product)/_fixtures/media/attendee-2.jpg'
import mayaPhoto from '@/app/(product)/_fixtures/media/attendee-3.jpg'
import type { FixtureApp, FixtureConnect } from '@/app/(product)/_fixtures/types'
import { integrationCatalog } from '@/app/(product)/_lib/integrations/catalog.generated'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import type {
  CredentialToolPermissions,
  IntegrationCredential,
} from '@/app/(product)/_lib/integrations/credential-model'
import {
  gmailToolMetadata,
  providerMetadata,
} from '@/app/(product)/_lib/integrations/metadata.generated'

/** The person viewing Connect, who holds the example accounts. */
const viewer: IntegrationPerson = { id: 'emir', name: 'Emir Karabeg', email: 'emir@example.test' }
const nina: IntegrationPerson = {
  id: 'nina',
  name: 'Nina Patel',
  email: 'nina@example.test',
  src: ninaPhoto.src,
}
const alex: IntegrationPerson = {
  id: 'alex',
  name: 'Alex Chen',
  email: 'alex@example.test',
  src: alexPhoto.src,
}
const maya: IntegrationPerson = {
  id: 'maya',
  name: 'Maya Thompson',
  email: 'maya@example.test',
  src: mayaPhoto.src,
}
const daniel: IntegrationPerson = { id: 'daniel', name: 'Daniel Kim', email: 'daniel@example.test' }
const people = [viewer, nina, alex, maya, daniel]

type AccountMethod = 'oauth' | 'service_account' | 'mcp' | 'slack'

interface ExampleAccount {
  id: string
  label: string
  method: AccountMethod
  status: 'active' | 'needs_reauth'
  canReconnect: boolean
  permissions?: CredentialToolPermissions
}

function account(id: string, label: string, method: AccountMethod): ExampleAccount {
  return { id, label, method, status: 'active', canReconnect: true }
}

const gmail: ExampleAccount = {
  ...account('gmail-primary', 'emir@sim.ai', 'oauth'),
  permissions: {
    read: 'allow',
    write: 'ask',
    canAutoApprove: true,
    tools: gmailToolMetadata.map((tool) => ({ ...tool, override: null })),
  },
}

/** The accounts the viewer holds per app; an app listed without one is connectable but empty. */
const full: Record<string, ExampleAccount | null> = {
  fireflies: account('fireflies', 'Fireflies', 'service_account'),
  github: account('github', 'emir@sim.ai', 'oauth'),
  gmail,
  google_calendar: account('calendar', 'emir@sim.ai', 'oauth'),
  google_drive: account('drive', 'emir@sim.ai', 'oauth'),
  hubspot: account('hubspot', 'HubSpot', 'mcp'),
  linear: null,
  notion: null,
  salesforce: { ...account('crm', 'emir@sim.ai', 'oauth'), status: 'needs_reauth' },
  slack: null,
}

const stress: Record<string, ExampleAccount | null> = {
  ...full,
  gmail: {
    ...gmail,
    permissions: {
      read: 'ask',
      write: 'ask',
      canAutoApprove: false,
      tools: gmail.permissions?.tools ?? [],
    },
  },
  coda: null,
  jira: null,
  lucid: null,
  zoom: null,
  confluence: { ...account('confluence', 'engineering@sim.ai', 'oauth'), canReconnect: false },
  google_meet: null,
  granola: null,
  gitlab: null,
}

/** Every catalog app, then each Search provider it lacks, with the viewer's credentials. */
export function connectFixture(scenario: Scenario): FixtureConnect {
  if (scenario === 'empty') return { apps: [], viewer }
  const accounts = scenario === 'full' ? full : stress
  const catalogIds = new Set(integrationCatalog.map((entry) => entry.id))
  const apps: FixtureApp[] = [
    ...integrationCatalog.map((entry) => ({
      providerId: entry.id,
      name: entry.name,
      description: entry.description,
      category: entry.category,
      docsUrl: entry.docsUrl,
      credentials: credentialExamples(entry.id, accounts[entry.id] ?? null, scenario),
    })),
    ...providerMetadata
      .filter((provider) => provider.id in accounts && !catalogIds.has(provider.id))
      .map((provider) => ({
        providerId: provider.id,
        name: provider.name,
        description: provider.description,
        category: provider.category,
        docsUrl: provider.setupGuideUrl,
        credentials: credentialExamples(provider.id, accounts[provider.id] ?? null, scenario),
      })),
  ]
  return { apps, viewer }
}

function credentialExamples(
  appId: string,
  account: ExampleAccount | null,
  scenario: Scenario
): IntegrationCredential[] {
  const member = (id: string, role: 'admin' | 'member', inherited = false) => {
    const person = people.find((entry) => entry.id === id)
    if (!person) throw new Error('Credential example member is missing')
    return {
      ...person,
      userId: person.id,
      role,
      roleSource: inherited ? ('workspace-admin' as const) : ('explicit' as const),
      explicitAdmin: !inherited && role === 'admin',
      status: 'active' as const,
    }
  }
  const scope = {
    kind: 'workspace',
    id: 'customer-operations',
    name: 'Customer operations',
  } as const
  const credentials: IntegrationCredential[] = account
    ? [
        {
          id: account.id,
          providerId:
            integrationCatalog
              .find((entry) => entry.id === appId)
              ?.connections.find((entry) => entry.kind === account.method)?.providerId ?? appId,
          type: account.method,
          displayName: account.label,
          description: appId === 'gmail' ? 'Customer conversations and account updates.' : '',
          accountLabel: account.label,
          role: 'admin',
          status: account.status,
          canReconnect: account.canReconnect,
          scope: account.method === 'oauth' ? scope : { kind: 'personal', ownerId: viewer.id },
          members: [member(viewer.id, 'admin')],
          permissions: account.permissions,
        },
      ]
    : []
  if (['gmail', 'google_calendar', 'google_drive'].includes(appId)) {
    credentials.push({
      id: 'google-team-service',
      providerId: 'google-service-account',
      type: 'service_account',
      displayName: 'Customer operations service account',
      description: 'Shared automation for the customer operations team.',
      accountLabel: 'operations@customer-operations.iam.gserviceaccount.com',
      role: 'admin',
      status: 'active',
      canReconnect: true,
      scope,
      members: [
        member('nina', 'admin'),
        member(viewer.id, 'admin', true),
        member('alex', 'member'),
      ],
    })
  }
  if (scenario === 'stress' && appId === 'github') {
    credentials.push({
      id: 'github-engineering',
      providerId: 'github-repo',
      type: 'oauth',
      displayName: 'Engineering repositories',
      description: 'Repository access shared by the engineering team.',
      role: 'member',
      status: 'active',
      canReconnect: false,
      scope: { kind: 'workspace', id: 'engineering', name: 'Engineering' },
      members: [member('alex', 'admin'), member(viewer.id, 'member')],
    })
  }
  if (scenario === 'stress' && appId === 'gitlab') {
    const organizationMembers = [
      member('nina', 'admin'),
      {
        ...member(viewer.id, 'admin'),
        roleSource: 'organization-admin' as const,
        explicitAdmin: false,
      },
      member('alex', 'member'),
      { ...member('daniel', 'member'), status: 'pending' as const },
    ]
    credentials.push(
      {
        id: 'gitlab-personal',
        providerId: 'gitlab',
        type: 'personal_token',
        displayName: 'My GitLab account',
        description: '',
        instanceUrl: 'https://gitlab.com',
        instanceLabel: 'GitLab instance',
        role: 'admin',
        status: 'active',
        canReconnect: true,
        scope: { kind: 'personal', ownerId: viewer.id },
        members: [member(viewer.id, 'admin')],
      },
      {
        id: 'gitlab-organization',
        providerId: 'gitlab',
        type: 'oauth',
        displayName: 'Organization automations',
        description: 'Repository automation shared with selected organization members.',
        role: 'admin',
        status: 'active',
        canReconnect: false,
        scope: { kind: 'organization', id: 'sim', name: 'Sim Enterprise' },
        members: organizationMembers,
      },
      {
        id: 'gitlab-managed',
        providerId: 'gitlab',
        type: 'oauth',
        displayName: 'Managed repositories',
        description: 'Organization-managed repository access.',
        role: 'member',
        status: 'active',
        canReconnect: false,
        scope: { kind: 'organization-managed', id: 'sim', name: 'Sim Enterprise' },
        members: organizationMembers.filter((entry) => entry.status === 'active'),
      }
    )
  }
  return credentials
}
