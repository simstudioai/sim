/**
 * Hand-authored search titles, descriptions and FAQs for integrations whose pages the previous
 * website (`apps/sim/app/(landing)/integrations/data/seo-content.ts`, removed when the website moved
 * to simstudioai/site) had tuned. Keyed by catalog slug; any integration absent here, or any field
 * left out, uses the generated default in `@/lib/integrations/seo`.
 */

interface IntegrationSeoOverride {
  /** Full title, used verbatim: it carries its own brand. */
  title?: string
  description?: string
  faqs?: readonly { question: string; answer: string }[]
}

export const INTEGRATION_SEO_OVERRIDES: Readonly<Record<string, IntegrationSeoOverride>> = {
  github: {
    title: 'GitHub Workflow Automation | Sim',
    description:
      'Build GitHub automation in Sim. Use GitHub workflow automation for pull requests, pushes, issues, and releases with AI agents.',
    faqs: [
      {
        question: 'Can a Sim agent open pull requests, triage issues, and comment on GitHub?',
        answer:
          'Yes. Sim’s GitHub block includes Create pull request, Create issue comment, Create PR comment, Create PR review, Add issue labels, and Add issue assignees, and an Agent block can choose which to run. Issue Opened and PR Opened triggers start the workflow when GitHub delivers the event, so triage and review comments do not wait on a schedule.',
      },
      {
        question: 'What GitHub events can start a Sim workflow?',
        answer:
          'Sim has GitHub triggers for Issue Opened, Issue Closed, Issue Comment, PR Opened, PR Closed, PR Merged, PR Comment, PR Reviewed, Code Push, Release Published, and Actions Workflow Run. Each one uses a webhook URL that you add in your repository’s Settings > Webhooks, with an optional webhook secret.',
      },
      {
        question: 'Can Sim use a GitHub MCP server?',
        answer:
          'Sim can connect a remote MCP server that uses Streamable HTTP and give its tools to an Agent block or run them through the MCP block; local stdio servers are not supported. Sim does not ship its own GitHub MCP server, and its built-in GitHub block covers pull requests, issues, files, branches, releases, and Actions without one.',
      },
      {
        question: 'How do I connect GitHub to Sim?',
        answer:
          'Add a GitHub block to a workflow and enter a GitHub personal access token in its credential field. Choose an operation such as Get PR details or Create issue, or switch the block to trigger mode and pick a GitHub event. Test the workflow, then deploy it to run on live events.',
      },
      {
        question: 'What is the difference between Sim and Zapier for GitHub?',
        answer:
          'Zapier’s GitHub triggers poll for new data, and its free plan allows two-step Zaps, so a Zap with an AI step between the trigger and the action needs a paid plan. Sim receives GitHub webhooks directly and includes Agent blocks in every workflow. Choose Sim when an agent should read code or issue context before acting.',
      },
    ],
  },
  shopify: {
    title: 'Shopify Automation with Sim',
    description:
      'Build Shopify automation in Sim. Manage products, orders, customers, inventory, and fulfillment with AI agents. Free to start.',
    faqs: [
      {
        question: 'Can a Sim agent update Shopify inventory and flag low stock?',
        answer:
          'Yes, on a schedule. Sim’s Shopify block can list inventory items with available and on-hand quantities, get an inventory level at a location, and change a variant’s quantity by a set amount with Adjust Inventory. A Schedule trigger can run an Agent block that flags low-stock variants and posts them to Slack, because Sim has no Shopify trigger that fires when inventory changes.',
      },
      {
        question: 'What Shopify order and inventory operations does Sim support?',
        answer:
          'Sim supports Get Order, List Orders, Update Order (note, tags, and email), and Cancel Order, plus List Inventory Items, Get Inventory Level, Adjust Inventory, and List Locations. Fulfillment operations include Create Fulfillment, List Fulfillment Orders, and Update Fulfillment Tracking. Product, variant, customer, and collection operations are also available.',
      },
      {
        question: 'Does Sim have Shopify triggers?',
        answer:
          'No. Sim does not have a native Shopify trigger, so Shopify workflows in Sim usually start from a Schedule trigger or another trigger in the workflow. If a workflow must start the moment an order or inventory event fires, Zapier and n8n both offer Shopify triggers.',
      },
      {
        question: 'How do I connect Shopify to Sim?',
        answer:
          'Add a Shopify block to a workflow and connect your store with OAuth. Choose an operation such as List Orders or Adjust Inventory, test the workflow, and deploy it. Orders normally cover the last 60 days, and older orders and protected customer fields require Shopify approval.',
      },
      {
        question: 'What is the difference between Sim and Zapier for Shopify?',
        answer:
          'Zapier offers instant Shopify triggers and inventory actions, but its free plan allows two-step Zaps, so a Zap with an AI step between the trigger and the action needs a paid plan. Sim includes Agent blocks in every workflow and runs Shopify checks on a schedule. Choose Sim when an agent should decide which products, orders, or quantities need attention.',
      },
    ],
  },
  snowflake: {
    title: 'Snowflake Automation with Sim',
    description:
      'Build Snowflake automation in Sim. Run SQL, ask Cortex Analyst, and manage warehouses and tasks with AI agents. Free to start.',
    faqs: [
      {
        question: 'Which AI agent builders integrate with Snowflake for data queries?',
        answer:
          'Sim integrates with Snowflake through a block that runs parameterized SQL, lists databases, schemas, and tables, inspects schemas, and asks Cortex Analyst questions in natural language. An Agent block can choose the query, read the results, and pass them to later steps. Zapier and n8n also connect to Snowflake for SQL and row operations.',
      },
      {
        question: 'Can Sim query Snowflake and post insights to Slack?',
        answer:
          'Yes. A Sim workflow can run Execute SQL or Ask Cortex Analyst, have an Agent block summarize the results, and send the summary with a Slack block. Start it with a Schedule trigger for recurring reports, because Sim has no trigger that fires on Snowflake data changes.',
      },
      {
        question: 'Does Sim support an MCP server for querying Snowflake?',
        answer:
          'Sim can connect a remote MCP server that uses Streamable HTTP and give its tools to an Agent block, so a Snowflake MCP server your team runs can be added as agent tools. Sim does not ship its own Snowflake MCP server, and its built-in Snowflake block runs SQL and Cortex Analyst without one. Sim can also expose a deployed workflow, such as one that runs a Snowflake query, as a tool on an MCP server for external MCP clients.',
      },
      {
        question: 'How do I connect Snowflake to Sim?',
        answer:
          'Create a Snowflake programmatic access token, add a Snowflake block to a workflow, and enter the token with your account details. Choose an operation such as Execute SQL or List Tables, test the workflow, and deploy it. Execute SQL runs whatever SQL the workflow passes it, so scope the token’s role to the data the workflow needs.',
      },
      {
        question: 'What is the difference between Sim and n8n for Snowflake?',
        answer:
          'n8n’s Snowflake node runs SQL queries and inserts or updates rows, and adding AI requires a separate AI Agent node. Sim’s Snowflake block also covers upserts, staged loads and unloads, warehouses, tasks, query history, stored procedures, and Cortex Analyst, with Agent blocks built into every workflow.',
      },
    ],
  },
  outlook: {
    title: 'Outlook Automation with Sim',
    description:
      'Build Outlook automation in Sim. Send, draft, route, and manage emails with AI agents using Outlook integration.',
  },
  box: {
    title: 'Box Workflow Automation | Box Automation with Sim',
    description:
      'Build Box workflow automation in Sim. Run Box automation for files, folders, search, and Box Sign with AI agents. Free to start.',
  },
  slack: {
    title: 'Slack Workflow Automation with Sim',
    description:
      'Build Slack workflow automation in Sim. Send messages, manage channels, and trigger agents with real-time Slack integration.',
    faqs: [
      {
        question: 'What Slack workflows can Sim automate?',
        answer:
          'Slack workflow automation uses messages and channel events to start work in connected tools. Sim can route Slack messages, trigger alerts, summarize threads, update tickets, and coordinate incident response. You can use Sim to turn Slack conversations into tracked work without manually copying details.',
      },
      {
        question: 'How does routing and alerting work in Sim?',
        answer:
          'Routing and alerting send selected Slack messages to the people or channels responsible for responding. Sim uses Slack events and workflow logic to route a message or send an alert based on its content. This directs requests and incidents without requiring someone to monitor every channel.',
      },
      {
        question: 'Can Sim summarize Slack threads?',
        answer:
          'Thread summarization condenses a Slack conversation into its main points and relevant context. Sim can read a Slack thread and send the resulting summary to another Slack channel or a workflow that uses connected tools.',
      },
      {
        question: 'How does Sim update tickets from Slack?',
        answer:
          'A Slack-to-ticket workflow transfers conversation details into a connected ticketing tool. Sim can pass information from a Slack message or thread to the ticketing tool and update the matching record. You can use Sim to keep tickets current without entering the same information twice.',
      },
      {
        question: 'Does Sim support incident response in Slack?',
        answer:
          'Incident response workflows use Slack events to start response steps and coordinate follow-up. Sim can trigger an incident workflow from Slack and pass relevant context to connected response tools. This keeps responders informed and incident records current as the conversation develops.',
      },
      {
        question: 'What is the difference between Sim and Zapier for Slack?',
        answer:
          'Zapier supports trigger-action automation, while Sim centers Slack automation on workflows that can include AI agents. Sim workflows can interpret a Slack incident thread before routing the relevant information or updating a ticket. You can use Sim when the workflow needs to understand conversation context before taking action.',
      },
    ],
  },
  'twilio-sms': {
    faqs: [
      {
        question: 'What can I do with the Twilio SMS integration?',
        answer:
          "Sim's Twilio SMS integration lets an AI agent send SMS messages and receive SMS or MMS messages inside a workflow. You can combine Twilio SMS with Agent blocks and integrations such as AgentPhone and Discord. Combining these blocks lets you generate messages and coordinate responses across supported tools in one workflow.",
      },
      {
        question: 'How do I connect Twilio SMS to Sim?',
        answer:
          'A Twilio SMS connection authorizes Sim to use the Twilio actions and triggers you configure. Create an account at sim.ai, add a Twilio SMS block to a workflow, and enter the Twilio credentials requested in the connection settings. After you choose an action or trigger and test the workflow, you can deploy it to process supported Twilio events.',
      },
      {
        question: 'How do Twilio SMS triggers work?',
        answer:
          'A Twilio SMS trigger starts a Sim workflow when its webhook receives a supported Twilio event. Add a trigger block to the workflow, then configure the generated webhook URL in the relevant Twilio settings for Twilio SMS Received or Twilio Message Status events. The configured webhooks start matching workflows without scheduled polling.',
      },
      {
        question: 'What data does a Twilio SMS trigger provide?',
        answer:
          'A Twilio SMS trigger provides the fields in the webhook payload that Twilio sends to Sim. Twilio SMS Received events include data about an inbound SMS or MMS, which the workflow can pass to Agent blocks or later steps. Available fields vary by event and payload, so inspect a test event before mapping them.',
      },
    ],
  },
  airtable: {
    title: 'Airtable Automation with Sim',
    description:
      'Build Airtable workflow automation in Sim. Sync records and run an Airtable integration with AI agents.',
  },
  pipedrive: {
    title: 'Pipedrive Workflow Automation with Sim',
    description:
      'Build Pipedrive workflow automation in Sim. Run Pipedrive automation for deals, leads, activities, and pipelines.',
  },
  confluence: {
    title: 'Confluence Workflow Automation with Sim',
    description:
      'Build Confluence workflow automation in Sim. Read, update and trigger pages, comments, spaces and knowledge flows.',
  },
  jira: {
    title: 'Jira Automation with Sim',
    description:
      'Build Jira automation in Sim. Create, update, assign, and transition issues with AI agents and real-time triggers.',
  },
  salesforce: {
    title: 'Salesforce CRM Automation with Sim',
    description:
      'Automate Salesforce CRM with AI agents in Sim. Streamline workflows, sync data, and trigger actions automatically.',
  },
  hubspot: {
    title: 'HubSpot CRM Automation with Sim',
    description:
      'Build HubSpot automation workflows in Sim. Automate CRM updates, triggers, and follow-ups with AI agents. Free to start.',
  },
  notion: {
    title: 'Notion Automation with Sim',
    description:
      'Build Notion automation workflows in Sim. Create, update, and manage Notion pages with AI agents.',
  },
  supabase: {
    title: 'Supabase Automation with Sim',
    description:
      'Build Supabase automation in Sim. Connect your database to AI workflows and automate Supabase actions. Free to start.',
  },
  linkedin: {
    title: 'LinkedIn Automation with Sim',
    description:
      'Build LinkedIn automation workflows in Sim. Share posts, manage your presence, and connect LinkedIn to AI agents. Free to start.',
  },
  attio: {
    title: 'Attio Automation with Sim',
    description:
      'Build Attio automation in Sim. Manage CRM records, notes, tasks, lists, comments, and webhooks with AI agents. Free to start.',
  },
  lemlist: {
    title: 'Lemlist Automation with Sim',
    description:
      'Build Lemlist automation in Sim. Manage outreach activities, leads, replies, and emails with AI agents. Free to start.',
  },
  linear: {
    title: 'Linear Automation with Sim',
    description:
      'Build Linear automation in Sim. Manage issues, projects, cycles, comments, and product workflows with AI agents. Free to start.',
  },
  apollo: {
    title: 'Apollo CRM Automation with Sim',
    description:
      'Build Apollo CRM automation in Sim. Search, enrich, manage contacts, and run Apollo.io workflows with AI agents. Free to start.',
  },
  datadog: {
    title: 'Datadog Automation with Sim',
    description:
      'Build Datadog workflow automation in Sim. Monitor apps, logs, metrics, incidents, and alerts with AI agents. Free to start.',
  },
}
