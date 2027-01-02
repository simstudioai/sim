import { MailServerIcon } from '@/components/icons'
import type { TriggerConfig } from '@/triggers/types'

export const imapPollingTrigger: TriggerConfig = {
  id: 'imap_poller',
  name: 'IMAP Email Trigger',
  provider: 'imap',
  description: 'Start a workflow when an IMAP-enabled mailbox receives matching messages.',
  version: '1.0.0',
  icon: MailServerIcon,
  polling: true,

  subBlocks: [
    // Connection settings
    {
      id: 'host',
      title: 'IMAP Server',
      type: 'short-input',
      placeholder: 'imap.example.com',
      description: 'IMAP server hostname (e.g., imap.gmail.com, outlook.office365.com)',
      required: true,
      mode: 'trigger',
    },
    {
      id: 'port',
      title: 'Port',
      type: 'short-input',
      placeholder: '993',
      description: 'IMAP port (993 for SSL/TLS, 143 for STARTTLS)',
      defaultValue: '993',
      required: true,
      mode: 'trigger',
    },
    {
      id: 'secure',
      title: 'Use SSL/TLS',
      type: 'switch',
      defaultValue: true,
      description: 'Enable SSL/TLS encryption (recommended for port 993)',
      required: false,
      mode: 'trigger',
    },
    // Authentication
    {
      id: 'username',
      title: 'Username',
      type: 'short-input',
      placeholder: 'user@example.com',
      description: 'Email address or username for authentication',
      required: true,
      mode: 'trigger',
    },
    {
      id: 'password',
      title: 'Password',
      type: 'short-input',
      password: true,
      placeholder: 'App password or email password',
      description: 'Password or app-specific password (for Gmail, use an App Password)',
      required: true,
      mode: 'trigger',
    },
    // Mailbox selection
    {
      id: 'mailbox',
      title: 'Mailboxes to Monitor',
      canvasNoun: 'a mailbox',
      type: 'dropdown',
      selectorKey: 'imap.mailboxes',
      multiSelect: true,
      placeholder: 'Select mailboxes to monitor',
      description:
        'Choose which mailbox/folder(s) to monitor for new emails. Leave empty to monitor INBOX.',
      required: false,
      dependsOn: ['host', 'port', 'secure', 'username', 'password'],
      mode: 'trigger',
    },
    // Email filtering
    {
      id: 'searchCriteria',
      title: 'Search Criteria',
      type: 'code',
      placeholder: '{ "unseen": true }',
      description: 'ImapFlow search criteria as JSON object. Default: unseen messages only.',
      defaultValue: '{ "unseen": true }',
      required: false,
      mode: 'trigger',
    },
    // Processing options
    {
      id: 'markAsRead',
      title: 'Mark as Read',
      type: 'switch',
      defaultValue: true,
      description: 'Automatically mark emails as read (SEEN) after processing',
      required: false,
      mode: 'trigger',
    },
    {
      id: 'includeAttachments',
      title: 'Include Attachments',
      type: 'switch',
      defaultValue: false,
      description: 'Download and include email attachments in the trigger payload',
      required: false,
      mode: 'trigger',
    },
    // Instructions
    {
      id: 'triggerInstructions',
      title: 'Setup Instructions',
      hideFromPreview: true,
      type: 'text',
      defaultValue: [
        'Enter your IMAP server details (host, port, SSL settings)',
        'Enter your email credentials (username and password)',
        'For Gmail: Use an <a href="https://support.google.com/accounts/answer/185833" target="_blank">App Password</a> instead of your regular password',
        'Select the mailbox to monitor (INBOX is most common)',
        'Optionally configure search criteria and processing options',
        'The system will automatically check for new emails and trigger your workflow',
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
    email: {
      messageId: {
        type: 'string',
        description: 'RFC Message-ID header',
      },
      subject: {
        type: 'string',
        description: 'Email subject line',
      },
      from: {
        type: 'string',
        description: 'Sender email address',
      },
      to: {
        type: 'string',
        description: 'Recipient email address',
      },
      cc: {
        type: 'string',
        description: 'CC recipients',
      },
      date: {
        type: 'string',
        description: 'Email date in ISO format',
      },
      bodyText: {
        type: 'string',
        description: 'Plain text email body',
      },
      bodyHtml: {
        type: 'string',
        description: 'HTML email body',
      },
      mailbox: {
        type: 'string',
        description: 'Mailbox/folder where email was received',
      },
      hasAttachments: {
        type: 'boolean',
        description: 'Whether email has attachments',
      },
      attachments: {
        type: 'file[]',
        description: 'Array of email attachments as files (if includeAttachments is enabled)',
      },
    },
    timestamp: {
      type: 'string',
      description: 'Event timestamp',
    },
  },
}
