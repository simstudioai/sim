import { SupermemoryIcon } from '@/components/icons'
import { AuthMode, type BlockConfig, type BlockMeta, IntegrationType } from '@/blocks/types'
import { mapperOperation, parseOptionalNumberInput } from '@/blocks/utils'

export const SupermemoryBlock: BlockConfig = {
  type: 'supermemory',
  name: 'Supermemory',
  description: 'Add, search, and recall memories with Supermemory',
  authMode: AuthMode.ApiKey,
  longDescription:
    'Give agents memory that lasts across runs. Add text, conversations, and URLs to a Supermemory namespace, search it for relevant memories and source passages, and read the profile Supermemory keeps for each user or project, so a workflow remembers people, past runs, and decisions.',
  docsLink: 'https://docs.sim.ai/integrations/supermemory',
  category: 'tools',
  integrationType: IntegrationType.AI,
  bgColor: '#0562EF',
  icon: SupermemoryIcon,
  canvasPresentation: {
    defaultTitle: 'Supermemory',
    sentences: {
      byOperation: {
        supermemory_add: [
          { text: 'Remember', field: 'content', core: true },
          { text: 'for', field: 'namespace', core: true },
        ],
        supermemory_search: [
          { text: 'Search', field: 'namespace', core: true },
          { text: 'for', field: 'query', core: true },
        ],
        supermemory_profile: [{ text: 'Read profile of', field: 'namespace', core: true }],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'Add Memory', id: 'supermemory_add' },
        { label: 'Search Memories', id: 'supermemory_search' },
        { label: 'Get Profile', id: 'supermemory_profile' },
      ],
      value: () => 'supermemory_search',
    },
    {
      id: 'credential',
      title: 'Supermemory Account',
      type: 'oauth-input',
      serviceId: 'supermemory',
      credentialKind: 'service-account',
      canonicalParamId: 'oauthCredential',
      mode: 'basic',
      placeholder: 'Select Supermemory credential',
      required: true,
    },
    {
      id: 'manualCredential',
      title: 'Supermemory Account',
      type: 'short-input',
      canonicalParamId: 'oauthCredential',
      mode: 'advanced',
      placeholder: 'Enter credential ID',
      required: true,
    },
    {
      id: 'namespace',
      title: 'Namespace',
      type: 'short-input',
      placeholder: 'user_123',
      required: true,
    },
    {
      id: 'content',
      title: 'Content',
      type: 'long-input',
      condition: { field: 'operation', value: 'supermemory_add' },
      placeholder: 'Text, a conversation, or a URL to remember',
      required: true,
    },
    {
      id: 'documentId',
      title: 'Document ID',
      type: 'short-input',
      condition: { field: 'operation', value: 'supermemory_add' },
      placeholder: 'conv_123 (reuse it to add to the same document)',
    },
    {
      id: 'metadata',
      title: 'Metadata',
      type: 'code',
      language: 'json',
      condition: { field: 'operation', value: 'supermemory_add' },
      placeholder: '{"source": "slack", "channel": "support"}',
      mode: 'advanced',
    },
    {
      id: 'dreaming',
      title: 'Processing Mode',
      type: 'dropdown',
      condition: { field: 'operation', value: 'supermemory_add' },
      options: [
        { label: 'Dynamic', id: 'dynamic' },
        { label: 'Instant (one extra operation)', id: 'instant' },
      ],
      value: () => 'dynamic',
      mode: 'advanced',
    },
    {
      id: 'query',
      title: 'Query',
      type: 'short-input',
      condition: { field: 'operation', value: 'supermemory_search' },
      placeholder: 'What does this customer prefer for delivery?',
      required: true,
    },
    {
      id: 'searchMode',
      title: 'Search Mode',
      type: 'dropdown',
      condition: { field: 'operation', value: 'supermemory_search' },
      options: [
        { label: 'Memories and passages', id: 'hybrid' },
        { label: 'Memories only', id: 'memories' },
        { label: 'Passages only', id: 'chunks' },
      ],
      value: () => 'hybrid',
    },
    {
      id: 'limit',
      title: 'Max Results',
      type: 'short-input',
      condition: { field: 'operation', value: 'supermemory_search' },
      placeholder: '1 to 100 (defaults to 10)',
      mode: 'advanced',
    },
    {
      id: 'threshold',
      title: 'Minimum Relevance',
      type: 'short-input',
      condition: { field: 'operation', value: 'supermemory_search' },
      placeholder: '0 to 1 (defaults to 0.3)',
      mode: 'advanced',
    },
  ],
  tools: {
    access: ['supermemory_add', 'supermemory_search', 'supermemory_profile'],
    config: {
      tool: (params) => params.operation,
      params: (params, context) => {
        const isSearch = mapperOperation(params, context) === 'supermemory_search'
        return {
          ...params,
          limit: isSearch
            ? parseOptionalNumberInput(params.limit, 'Max Results', {
                integer: true,
                min: 1,
                max: 100,
              })
            : undefined,
          threshold: isSearch
            ? parseOptionalNumberInput(params.threshold, 'Minimum Relevance', { min: 0, max: 1 })
            : undefined,
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    oauthCredential: { type: 'string', description: 'Saved Supermemory API key credential ID' },
    namespace: { type: 'string', description: 'Namespace for one user or project' },
    content: { type: 'string', description: 'Text, conversation, or URL to remember' },
    documentId: {
      type: 'string',
      description: 'Your own document ID; reuse it to add to the same document',
    },
    metadata: { type: 'json', description: 'Key-value metadata stored on the document' },
    dreaming: { type: 'string', description: 'Processing mode: dynamic or instant' },
    query: { type: 'string', description: 'Question, topic, or phrase to search for' },
    searchMode: { type: 'string', description: 'Search mode: hybrid, memories, or chunks' },
    limit: { type: 'number', description: 'Maximum number of results' },
    threshold: { type: 'number', description: 'Minimum relevance score from 0 to 1' },
  },
  outputs: {
    id: {
      type: 'string',
      description: 'Document ID, the same as the document ID you sent when you set one',
      condition: { field: 'operation', value: 'supermemory_add' },
    },
    status: {
      type: 'string',
      description:
        'Processing state after the request (queued, extracting, chunking, embedding, indexing, done, failed, or unknown)',
      condition: { field: 'operation', value: 'supermemory_add' },
    },
    results: {
      type: 'array',
      description:
        'Matching results, most relevant first (id, memory, chunk, similarity, metadata, isLatest, isInference, system with createdAt and updatedAt)',
      condition: { field: 'operation', value: 'supermemory_search' },
    },
    searchTime: {
      type: 'number',
      description: 'Server-side search time in milliseconds',
      condition: { field: 'operation', value: 'supermemory_search' },
    },
    static: {
      type: 'array',
      description: 'Lasting facts about the subject (id, memory)',
      condition: { field: 'operation', value: 'supermemory_profile' },
    },
    dynamic: {
      type: 'array',
      description: 'Recent or changing context (id, memory)',
      condition: { field: 'operation', value: 'supermemory_profile' },
    },
    buckets: {
      type: 'json',
      description:
        'Topic sections keyed by bucket name, such as preferences, each a list of (id, memory)',
      condition: { field: 'operation', value: 'supermemory_profile' },
    },
  },
}

export const SupermemoryBlockMeta = {
  tags: ['agentic', 'llm', 'knowledge-base', 'vector-search'],
  url: 'https://supermemory.ai',
  templates: [
    {
      icon: SupermemoryIcon,
      title: 'Supermemory support agent that remembers customers',
      prompt:
        "Build a workflow that runs when a new Zendesk ticket arrives, uses the requester's Zendesk user ID as their Supermemory namespace, reads their profile and searches that namespace for past conversations about the same problem, has an agent draft a reply that uses that history, and adds the ticket and the final reply back to Supermemory under the ticket ID.",
      modules: ['agent', 'workflows'],
      category: 'support',
      tags: ['support', 'personalization'],
      alsoIntegrations: ['zendesk'],
      featured: true,
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory Slack bot with team memory',
      prompt:
        "Create a workflow that answers questions posted in a Slack channel: it searches our team's Supermemory namespace for relevant memories and source passages, has an agent answer with that context and say when it found nothing, and adds every message that records a decision to the same namespace.",
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['knowledge', 'team'],
      alsoIntegrations: ['slack'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory decision log for scheduled runs',
      prompt:
        'Build a scheduled workflow that, before it acts, searches a Supermemory namespace for what earlier runs found and decided, uses that to skip work already done, and at the end adds a short summary of this run with its date and outcome as metadata.',
      modules: ['scheduled', 'agent', 'workflows'],
      category: 'operations',
      tags: ['automation', 'monitoring'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory personalized follow-up emails',
      prompt:
        "Create a workflow that reads customers from a Sim table, each row with a user ID and an email address, gets each customer's Supermemory profile with their user ID as the namespace, has an agent write a short follow-up that mentions their current goals and preferences, and sends it to their email address from Gmail.",
      modules: ['tables', 'agent', 'workflows'],
      category: 'marketing',
      tags: ['email', 'personalization'],
      alsoIntegrations: ['gmail'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory meeting memory',
      prompt:
        "Build a workflow that adds every meeting transcript to a project's Supermemory namespace with the meeting date and attendees as metadata, then answers questions like what we decided about pricing by searching that namespace and citing the passages it used.",
      modules: ['agent', 'workflows'],
      category: 'productivity',
      tags: ['meetings', 'knowledge'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory GitHub issue triage with history',
      prompt:
        'Create a workflow that runs when a GitHub issue is opened, searches a Supermemory namespace named from the repository ID, such as repo_123456, for similar past issues and the decisions made on them, has an agent comment with likely duplicates and relevant context, and adds the new issue to the namespace under its issue number.',
      modules: ['agent', 'workflows'],
      category: 'engineering',
      tags: ['triage', 'automation'],
      alsoIntegrations: ['github'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory user profiles in a table',
      prompt:
        "Build a scheduled workflow that reads user IDs from a Sim table, gets each user's Supermemory profile, and writes their lasting facts and recent context back to the row so the team can review what Supermemory knows about each user.",
      modules: ['scheduled', 'tables', 'workflows'],
      category: 'operations',
      tags: ['reporting', 'personalization'],
    },
    {
      icon: SupermemoryIcon,
      title: 'Supermemory sales call prep',
      prompt:
        "Create a workflow that takes an account ID and meeting ID before a sales call, uses the account ID as the Supermemory namespace and searches it for past calls, objections, and promises, has an agent post a one-page brief for the rep in Slack, and after the call adds the rep's notes to the same namespace under the meeting ID.",
      modules: ['agent', 'workflows'],
      category: 'sales',
      tags: ['sales', 'meetings'],
      alsoIntegrations: ['slack'],
    },
  ],
  skills: [
    {
      name: 'remember-with-supermemory',
      description:
        'Add conversations, notes, and URLs to Supermemory so later runs can recall them.',
      content:
        '# Remember with Supermemory\n\nStore what a workflow learns so the next run starts with it.\n\n## Steps\n1. Pick one namespace per user or project, such as user_123, and use it for every add and search about them.\n2. Use Add Memory with plain text, a conversation transcript, or a URL in Content.\n3. Set a Document ID from your own system, such as a conversation or ticket ID, and reuse it so new messages join the same document.\n4. Add Metadata such as the source or channel when you will want to tell documents apart later.\n5. Supermemory processes content in the background; choose the Instant processing mode only when a later step searches or reads the profile right away, since it bills one extra operation.\n\n## Output\nThe document ID and its processing status, such as queued.\n\nReference: https://supermemory.ai/docs/ingestion/add-memories',
    },
    {
      name: 'recall-with-supermemory-search',
      description:
        'Search a Supermemory namespace for the memories and source passages that answer a question.',
      content:
        '# Recall with Supermemory Search\n\nGive an agent the context it needs before it answers or acts.\n\n## Steps\n1. Use Search Memories on the namespace of the user or project in question.\n2. Write the query as a plain question or topic, such as "What does this customer prefer for delivery?"\n3. Keep the hybrid mode to get learned memories and source passages together; choose memories only for facts, or passages only for the original text.\n4. Raise Minimum Relevance for fewer, closer matches, or lower it when too few results come back; set Max Results to keep the context short.\n5. Pass each result\'s memory or chunk text to the agent, and treat an empty result list as nothing known.\n\n## Output\nResults ranked by relevance, each with its memory or passage text, similarity score, and metadata.\n\nReference: https://supermemory.ai/docs/recall/search',
    },
    {
      name: 'personalize-with-supermemory-profile',
      description:
        "Read the profile Supermemory keeps for a user and use it to personalize an agent's reply.",
      content:
        "# Personalize with a Supermemory Profile\n\nStart every reply with what is already known about the person.\n\n## Steps\n1. Use Get Profile with the user's namespace; it needs no query.\n2. Put the static facts (lasting preferences and details) and the dynamic context (current goals and recent activity) into the agent's instructions.\n3. Read the buckets section for topic groups: the built-in preferences bucket, plus any buckets set up for your organization or for this namespace.\n4. Pair the profile with Search Memories when the reply also needs details about one topic.\n5. Add the new conversation back with Add Memory so the profile stays current.\n\n## Output\nThe static facts, dynamic context, and topic buckets for the namespace.\n\nReference: https://supermemory.ai/docs/recall/user-profiles",
    },
  ],
} as const satisfies BlockMeta
