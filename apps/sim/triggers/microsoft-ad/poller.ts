import { AzureIcon } from '@/components/icons'
import type { TriggerConfig } from '@/triggers/types'

export const microsoftAdPollingTrigger: TriggerConfig = {
  id: 'microsoft_ad_poller',
  name: 'Azure AD Change Trigger',
  provider: 'microsoft-ad',
  description:
    'Triggers when users or groups are created, updated, or deleted in Azure AD (Microsoft Entra ID)',
  version: '1.0.0',
  icon: AzureIcon,
  polling: true,

  subBlocks: [
    {
      id: 'triggerCredentials',
      title: 'Credentials',
      type: 'oauth-input',
      description: 'Connect a Microsoft account that can read users and groups.',
      serviceId: 'microsoft-ad',
      requiredScopes: [],
      required: true,
      mode: 'trigger',
      canonicalParamId: 'oauthCredential',
    },
    {
      id: 'watchedResource',
      title: 'Watch',
      type: 'dropdown',
      options: [
        { id: 'users', label: 'Users' },
        { id: 'groups', label: 'Groups' },
      ],
      defaultValue: 'users',
      description: 'Which directory objects to watch.',
      required: true,
      mode: 'trigger',
    },
    {
      id: 'changeTypeFilter',
      title: 'Change Type',
      type: 'dropdown',
      options: [
        { id: '', label: 'All Changes' },
        { id: 'created', label: 'Created' },
        { id: 'updated', label: 'Updated' },
        { id: 'deleted', label: 'Deleted' },
        { id: 'members_changed', label: 'Members Changed (groups only)' },
      ],
      defaultValue: '',
      description:
        'Only trigger for one kind of change. Defaults to all changes. For groups, Updated includes membership changes.',
      required: false,
      mode: 'trigger',
    },
    {
      id: 'triggerInstructions',
      title: 'Setup Instructions',
      hideFromPreview: true,
      type: 'text',
      defaultValue: [
        'Connect your Microsoft work or school account',
        'Choose whether to watch users or groups',
        'Optionally limit the trigger to one kind of change',
        'Changes made after the first check, about a minute after you deploy or edit this trigger, start a run',
      ]
        .map(
          (instruction, index) =>
            `<div class="mb-3"><strong>${index + 1}.</strong> ${instruction}</div>`
        )
        .join(''),
      mode: 'trigger',
    },
  ],

  outputs: {
    eventType: {
      type: 'string',
      description:
        'Change type: "created", "updated", "deleted", or "members_changed". A restored object is reported as updated.',
    },
    resource: { type: 'string', description: 'What changed: "users" or "groups"' },
    objectId: { type: 'string', description: 'Object ID of the user or group' },
    permanentlyDeleted: {
      type: 'boolean',
      description:
        'For a deletion, whether the object can no longer be restored. A deleted user can be reported again about 30 days later, when the deletion becomes permanent.',
    },
    user: {
      id: { type: 'string', description: 'User object ID' },
      displayName: { type: 'string', description: 'Display name' },
      givenName: { type: 'string', description: 'First name' },
      surname: { type: 'string', description: 'Last name' },
      userPrincipalName: { type: 'string', description: 'User principal name' },
      mail: { type: 'string', description: 'Email address' },
      jobTitle: { type: 'string', description: 'Job title' },
      department: { type: 'string', description: 'Department' },
      companyName: { type: 'string', description: 'Company name' },
      officeLocation: { type: 'string', description: 'Office location' },
      employeeId: { type: 'string', description: 'Employee ID' },
      userType: { type: 'string', description: 'Member or Guest' },
      accountEnabled: { type: 'boolean', description: 'Whether the account can sign in' },
      usageLocation: { type: 'string', description: 'Two-letter country code' },
      createdDateTime: { type: 'string', description: 'When the user was created' },
    },
    group: {
      id: { type: 'string', description: 'Group object ID' },
      displayName: { type: 'string', description: 'Group name' },
      description: { type: 'string', description: 'Group description' },
      mail: { type: 'string', description: 'Group email address' },
      mailEnabled: { type: 'boolean', description: 'Whether mail is enabled' },
      securityEnabled: { type: 'boolean', description: 'Whether it is a security group' },
      groupTypes: { type: 'json', description: 'Group types' },
      visibility: { type: 'string', description: 'Group visibility' },
      createdDateTime: { type: 'string', description: 'When the group was created' },
      membersAdded: { type: 'json', description: 'Object IDs of members added' },
      membersRemoved: { type: 'json', description: 'Object IDs of members removed' },
    },
    timestamp: { type: 'string', description: 'When Sim read the change, in ISO format' },
  },
}
