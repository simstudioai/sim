import type { SourceImportScope } from '@sim/db/schema'

/**
 * The contract between the Glean connector, which reads one person's Glean, and the import that
 * writes what it reads into Sim. The connector returns these shapes and writes nothing.
 */

export const GLEAN_ITEM_KINDS = [
  'meeting',
  'artifact',
  'memory',
  'project_file',
  'go_link',
  'project',
  'agent',
  'chat',
] as const

export type GleanItemKind = (typeof GLEAN_ITEM_KINDS)[number]

/** A lasting reason one item could not be read. A passing failure is thrown instead. */
export const GLEAN_UNREADABLE_REASONS = [
  'missing_scope',
  'toolset_disabled',
  'unexpected_shape',
  'too_large',
] as const

export type GleanUnreadableReason = (typeof GLEAN_UNREADABLE_REASONS)[number]

export interface GleanSession {
  /** Whose import it reads for, which decides what it lists. */
  scope: SourceImportScope
  /** Who the person is and which kinds their sign-in can read. */
  probe(): Promise<GleanCapabilities>
  /** One page of the person's items of one kind, without their content. */
  discover(kind: GleanItemKind, page: GleanDiscoverPage): Promise<GleanDiscoverResult>
  /** One item in full. Throws on a failure worth retrying, so that is never recorded as a result. */
  read(ref: GleanItemRef): Promise<GleanReadResult>
}

export interface GleanPerson {
  gleanPersonId: string
  email: string
  name: string
}

/** Why a kind cannot be read with a sign-in: its permission is missing, or Glean does not offer it. */
export const GLEAN_KIND_REFUSALS = [
  'missing_scope',
  'toolset_disabled',
] as const satisfies readonly GleanUnreadableReason[]

/** `detail` names the permission or the tool, for whoever diagnoses it. It is never shown to a person. */
export type GleanKindReadability =
  { ok: true } | { ok: false; reason: (typeof GLEAN_KIND_REFUSALS)[number]; detail: string }

export interface GleanCapabilities {
  person: GleanPerson
  readable: Record<GleanItemKind, GleanKindReadability>
}

export interface GleanDiscoverPage {
  cursor?: string
  /** Lower bound on Glean's update time. Ignored where Glean has no such filter. */
  since?: Date
  /** The items that come over when they change, for a kind whose listing does not show every change. */
  ticked?: () => Promise<ReadonlySet<string>>
}

export interface GleanDiscoverResult {
  refs: GleanItemRef[]
  nextCursor?: string
  /** Glean's own "more results" flag, never inferred from the page size. */
  hasMore: boolean
  /**
   * `since` when Glean applied the page's lower bound, so items it left out may still exist. Only a
   * `full` listing that reaches its end shows that an unlisted item is gone.
   */
  coverage: 'full' | 'since'
  /** Items on this page that can never be imported, such as a meeting with only a transcript. */
  notImportable?: number
  /**
   * Items Glean has and did not open, so that they may be missing here or out of date, such as a
   * meeting whose transcript it refuses, or a project that does not say whose it is. Each listing
   * counts them anew.
   */
  unopened?: number
  /** Which items are the person's own could not be told, so all are given as someone else's. */
  ownersUnknown?: boolean
}

interface GleanRefFields {
  /** Stable in Glean and unique per kind. */
  externalId: string
  /** Changes whenever the item changes; an item is read again only when it differs. */
  versionKey: string
  title: string
  sourceUrl?: string
  updatedAt?: Date
  /** False for an item the person can open but does not own. */
  ownedByCaller: boolean
  /** Who owns it, where the listing says. Kept for the organization's import only. */
  ownerEmail?: string
  /** Short facts for the preview, such as an agent whose author Glean hides. */
  previewNotes?: string[]
  /** Left for the person to tick, such as what they may not know Glean has about them. */
  startsUnticked?: boolean
}

/** A meeting is its AI summary, the person's typed notes, or both. */
export type GleanMeetingPartsOf<Part> =
  { summary: Part; notes?: Part } | { summary?: Part; notes: Part }

/** One of a meeting's two Glean artifacts, as a listing knows it. */
export interface GleanMeetingPartRef {
  externalId: string
  /** Changes whenever this part changes. */
  versionKey: string
}

/**
 * A meeting's `externalId` follows whichever part Glean lists, so its parts are what tell a meeting
 * already imported from a new one. Its `versionKey` is both parts' joined.
 */
export interface GleanMeetingRef extends GleanRefFields {
  kind: 'meeting'
  parts: GleanMeetingPartsOf<GleanMeetingPartRef>
}

export interface GleanOtherRef extends GleanRefFields {
  kind: Exclude<GleanItemKind, 'meeting'>
}

export type GleanItemRef = GleanMeetingRef | GleanOtherRef

export type GleanReadResult =
  | { status: 'ok'; item: GleanItem }
  /** Deleted in Glean since it was listed. */
  | { status: 'gone' }
  | { status: 'unreadable'; reason: GleanUnreadableReason; detail: string }

export interface GleanOwner {
  name?: string
  email?: string
}

interface GleanItemFields extends GleanRefFields {
  createdAt?: Date
  owner?: GleanOwner
}

interface GleanMeetingAttendee {
  name?: string
  email?: string
}

/** One of a meeting's two Glean artifacts, in full. Never transcript text. */
export interface GleanMeetingPart extends GleanMeetingPartRef {
  markdown: string
  updatedAt?: Date
}

export interface GleanMeetingItem extends GleanItemFields {
  kind: 'meeting'
  parts: GleanMeetingPartsOf<GleanMeetingPart>
  /** When the meeting took place, where Glean says. */
  startedAt?: Date
  endedAt?: Date
  attendees: GleanMeetingAttendee[]
}

export interface GleanFile {
  bytes: Uint8Array
  fileName: string
  mimeType: string
}

export interface GleanArtifactComment {
  author: string
  createdAt?: Date
  text: string
  threadId: string
}

/** An artifact's content is text or a file, which can have an archive of others that go with it. */
type GleanArtifactContent =
  | { body: string; file?: undefined; otherFiles?: undefined }
  | { body?: undefined; file: GleanFile; otherFiles?: GleanFile }

export type GleanArtifactItem = GleanItemFields &
  GleanArtifactContent & {
    kind: 'artifact'
    /** Glean's own type, such as `paper`, `slide`, `spreadsheet`, `message`, `html_code` or `image`. */
    artifactType: string
    /** Absent when Glean would not give the comments; the artifact is still whole. */
    comments?: GleanArtifactComment[]
  }

export interface GleanChatCitation {
  title?: string
  /** Absent for what has no page, such as a file added to the chat. */
  url?: string
}

export interface GleanChatMessage {
  role: 'user' | 'assistant'
  text: string
  ts?: Date
  citations?: GleanChatCitation[]
  /** Glean has something here that cannot be brought over, such as a visual. `text` is empty. */
  leftOut?: boolean
}

export interface GleanChatItem extends GleanItemFields {
  kind: 'chat'
  /** Questions and answers, and where something was left out; progress steps are dropped. */
  messages: GleanChatMessage[]
  /** What the person asked first is not among the messages. */
  startMissing: boolean
  /** Glean lists a change well after the last message it gave, so the end may be missing. */
  endUnsure: boolean
  /** Glean marks it as something other than finished, so an answer may be missing or cut off. */
  unfinished: boolean
}

/** Something Glean remembers about the person: one topic they asked it to, or one other entry. */
export interface GleanMemoryItem extends GleanItemFields {
  kind: 'memory'
  /** The Glean entry it is in. What a person asked Glean to remember is all one entry. */
  entryId: string
  /** Its own name, whole; null without one, where the title is the start of its text. */
  name: string | null
  text: string
  /** The AI tool that saved it to Glean; absent for what is Glean's own or the person's. */
  savedBy?: string
  /** Glean concluded it by itself. The person never said it, and may not know of it. */
  isLearned?: boolean
}

/** A file with a project's instructions that an AI tool saved to Glean, such as a CLAUDE.md. */
export interface GleanProjectFileItem extends GleanItemFields {
  kind: 'project_file'
  /** Exactly as Glean has it. */
  text: string
}

export interface GleanGoLinkItem extends GleanItemFields {
  kind: 'go_link'
  alias: string
  /** Where it leads or, with a template, where it leads when no value is given. */
  destinationUrl?: string
  urlTemplate?: string
  description?: string
  unlisted: boolean
  /** Whether anyone in the company may change it, rather than its owner and people they chose. */
  editableByEveryone: boolean
}

/** Something in a project: a page, another project or a note of text. It says at least one thing. */
export interface GleanProjectEntry {
  isNote: boolean
  title?: string
  url?: string
  /** The kind of place it lives in, as Glean writes it: `CONFLUENCE`. */
  source?: string
  /** Why it is there or, for a note, what it says. */
  description?: string
}

/** A Glean project or collection. */
export interface GleanProjectItem extends GleanItemFields {
  kind: 'project'
  name: string
  description?: string
  items: GleanProjectEntry[]
  /** How many more Glean has and did not give. */
  missing: number
}

/** What an agent and each of its subagents are made of. */
export interface GleanAgentDefinition {
  name?: string
  description?: string
  instructions?: string
  /** Skills written into the agent itself. */
  skills: { name: string; content: string; files: { path: string; content: string }[] }[]
  /** Published skills and agents it refers to. */
  dependencies: { type: string; id: string }[]
  toolsets: { provider: string; tools: string[]; skipsConfirmation: boolean }[]
  /** Absent when Glean gave none, which for a whole agent means that it does not search Glean. */
  search?: { knowledgeProfileId?: string; datasources: string[]; urls: string[] }
  model?: { id?: string; mode?: string; followsUpgrades?: boolean }
}

export interface GleanAgentInputField {
  name: string
  type?: string
  description?: string
  defaultValue?: string
  optional: boolean
  options: string[]
}

/** A document event that starts an agent. */
export interface GleanAgentEvent {
  datasource?: string
  event?: string
  documentType?: string
  offsetSeconds?: number
  filters: { field?: string; operator?: string; values: string[] }[]
}

export interface GleanAgentTrigger {
  type?: string
  inputFields: GleanAgentInputField[]
  /** `frequency` is a cron expression. */
  schedule?: { frequency?: string; timezone?: string; startAt?: string }
  starters: { title: string; template: string }[]
  events: GleanAgentEvent[]
}

interface GleanAgentSlack {
  channels: { id: string; joinsUnasked: boolean }[]
  engagementInstructions?: string
  repliesElsewhere?: boolean
}

/** An agent as it is published, or as its draft has it. */
export interface GleanAgentVersion extends GleanAgentDefinition {
  subagents: GleanAgentDefinition[]
  trigger?: GleanAgentTrigger
  slack?: GleanAgentSlack
  usesOwnIdentity?: boolean
}

export interface GleanAgentItem extends GleanItemFields {
  kind: 'agent'
  /** The published version, or the draft of an agent that was never published. */
  current: GleanAgentVersion
  neverPublished: boolean
  /** A newer draft, where Glean gives one that differs. */
  draft?: GleanAgentVersion
  /** Glean would not say whether there is one. */
  draftRefused: boolean
  /** What it asks for and the names of its tools; absent when Glean would not give them. */
  schemas?: {
    inputs: GleanAgentInputField[]
    toolNames: string[]
  }
  /** Names of the fields Sim does not keep. Never what they held, which can be a credential. */
  leftOut: string[]
}

export type GleanItem =
  | GleanMeetingItem
  | GleanArtifactItem
  | GleanChatItem
  | GleanMemoryItem
  | GleanProjectFileItem
  | GleanGoLinkItem
  | GleanProjectItem
  | GleanAgentItem

export type GleanItemOf<K extends GleanItemKind> = Extract<GleanItem, { kind: K }>
