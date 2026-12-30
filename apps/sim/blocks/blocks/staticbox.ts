import { StaticBoxIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'

export const StaticBoxBlock: BlockConfig = {
  type: 'staticbox',
  name: 'StaticBox',
  description: 'Verify a staging release in hosted Chrome',
  longDescription:
    'Open an authorized HTTPS staging page in a StaticBox browser and check that the expected release marker appears in the visible text.',
  docsLink: 'https://docs.sim.ai/integrations/staticbox',
  category: 'tools',
  integrationType: IntegrationType.DevOps,
  authMode: AuthMode.OAuth,
  bgColor: '#0B1220',
  icon: StaticBoxIcon,
  canvasPresentation: {
    defaultTitle: 'Check Staging Release',
    sentences: {
      default: [
        { text: 'Check', field: 'pageUrl', core: true },
        { text: 'for', field: 'expectedText' },
      ],
    },
  },
  subBlocks: [
    {
      id: 'credential',
      title: 'StaticBox Connection',
      type: 'oauth-input',
      serviceId: 'staticbox',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select a StaticBox connection',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'StaticBox Credential ID',
      type: 'short-input',
      placeholder: 'Enter the saved credential ID',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      required: true,
    },
    {
      id: 'allowedHost',
      title: 'Allowed Hostname',
      type: 'short-input',
      placeholder: 'staging.example.com',
      required: true,
    },
    {
      id: 'pageUrl',
      title: 'Staging Page',
      type: 'short-input',
      placeholder: 'https://staging.example.com/releases',
      required: true,
    },
    {
      id: 'expectedText',
      title: 'Release Marker',
      type: 'short-input',
      placeholder: 'Enter a commit SHA or visible release label',
      required: true,
    },
  ],
  tools: {
    access: ['staticbox_check_page'],
    config: { tool: () => 'staticbox_check_page' },
  },
  inputs: {
    oauthCredential: { type: 'string', description: 'Saved StaticBox connection' },
    allowedHost: { type: 'string', description: 'Exact staging hostname' },
    pageUrl: { type: 'string', description: 'HTTPS staging page' },
    expectedText: { type: 'string', description: 'Case-sensitive visible release marker' },
  },
  outputs: {
    httpStatus: { type: 'number', description: 'Successful HTTP status of the staging page' },
  },
}

export const StaticBoxBlockMeta = {
  url: 'https://staticbox.co/staging?ref=sim_catalog#pipeline',
  tags: ['ci-cd', 'automation', 'monitoring'],
  templates: [
    {
      icon: StaticBoxIcon,
      title: 'Gate a staging deployment',
      prompt:
        'After a deployment webhook, use StaticBox to check that our staging release page displays the deployed commit SHA before continuing.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['deployment', 'testing'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Verify a pull request preview',
      prompt:
        'Use StaticBox to check a preview page on our approved staging hostname for a visible build label supplied by our CI job.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['preview', 'testing'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Check an authenticated staging page',
      prompt:
        'Use a dedicated StaticBox already signed in to our staging app to verify that its release page shows the expected version.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['staging', 'testing'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Verify a staging rollback',
      prompt:
        'When our rollback job finishes, use StaticBox to verify that the staging release page displays the restored version.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['rollback', 'testing'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Check a nightly staging build',
      prompt:
        'Schedule a StaticBox check that verifies the nightly build label on our staging release page and returns the successful HTTP status.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['schedule', 'staging'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Confirm a canary release',
      prompt:
        'Use StaticBox to verify the version label on our restricted canary staging page before making the next rollout step available.',
      modules: ['workflows'],
      category: 'engineering',
      tags: ['canary', 'deployment'],
    },
    {
      icon: StaticBoxIcon,
      title: 'Verify a configured staging release',
      prompt:
        'Give a release agent the StaticBox staging check so it can confirm a visible version label on our approved staging hostname.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['agent', 'staging'],
    },
  ],
  skills: [
    {
      name: 'verify-staging-release',
      description: 'Confirm a visible release marker on an authorized staging page after a deploy.',
      content:
        '# Verify a staging release\n\nUse StaticBox Check Staging Release after a staging deployment reports success. Use the configured allowed hostname, the HTTPS release page, and a literal release marker such as the deployed commit SHA. Report the HTTP status when the marker is found. If the check fails, stop the release handoff and report the error to the deployment owner.',
    },
  ],
} satisfies BlockMeta
