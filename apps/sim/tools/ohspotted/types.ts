import type { OutputProperty, ToolResponse } from '@/tools/types'

/** Signal read from an OhSpotted API response: one change found between two daily reads of a page. */
export interface OhSpottedSignal {
  signalId: string | null
  pageId: string | null
  pageName: string | null
  pageUrl: string | null
  kind: string | null
  importance: number | null
  before: string | null
  after: string | null
  link: string | null
  occurredAt: string | null
  unread: boolean | null
}

/** Followed page read from an OhSpotted API response. */
export interface OhSpottedPage {
  pageId: string | null
  kind: string | null
  url: string | null
  name: string | null
  headline: string | null
  status: string | null
  pauseReason: string | null
  muted: boolean | null
  waitingFirstRead: boolean | null
  unavailable: boolean | null
  unreadSignals: number | null
  latestSignal: OhSpottedSignal | null
  lastReadAt: string | null
  addedAt: string | null
}

export const OHSPOTTED_SIGNAL_OUTPUT_PROPERTIES = {
  signalId: {
    type: 'string',
    description: 'Id of the signal',
    optional: true,
  },
  pageId: {
    type: 'string',
    description: 'Id of the followed page it was found on',
    optional: true,
  },
  pageName: {
    type: 'string',
    description: "That page's name; null before its first read",
    optional: true,
  },
  pageUrl: {
    type: 'string',
    description: "That page's LinkedIn address",
    optional: true,
  },
  kind: {
    type: 'string',
    description:
      'What changed, e.g. hiring_on, hiring_off, job_opened, job_closed, job_state_changed, headcount_changed, followers_jump, tagline_changed, description_changed or new_post',
    optional: true,
  },
  importance: {
    type: 'number',
    description:
      '1: small news. 2: worth a look. 3: the kind of change you want to hear about quickly',
    optional: true,
  },
  before: {
    type: 'string',
    description: 'The previous value, when there is one',
    optional: true,
  },
  after: {
    type: 'string',
    description: "The new value, or what is new (a post's start)",
    optional: true,
  },
  link: {
    type: 'string',
    description: 'Where to see it on LinkedIn',
    optional: true,
  },
  occurredAt: {
    type: 'string',
    description: 'When it happened if the page says it, else when it was noticed',
    optional: true,
  },
  unread: {
    type: 'boolean',
    description: 'Found after the account last looked at the page',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const OHSPOTTED_PAGE_OUTPUT_PROPERTIES = {
  pageId: {
    type: 'string',
    description: 'Id of this entry of the list',
    optional: true,
  },
  kind: {
    type: 'string',
    description: 'Kind of page: company or job',
    optional: true,
  },
  url: {
    type: 'string',
    description: "The page's LinkedIn address",
    optional: true,
  },
  name: {
    type: 'string',
    description: 'Company or job name, from the latest read; null before it',
    optional: true,
  },
  headline: {
    type: 'string',
    description: "The company's tagline, or the company of a job post",
    optional: true,
  },
  status: {
    type: 'string',
    description: 'active or paused',
    optional: true,
  },
  pauseReason: {
    type: 'string',
    description:
      'Why a paused page is paused: user (you), credits (no credits left), plan (beyond the plan) or admin',
    optional: true,
  },
  muted: {
    type: 'boolean',
    description: 'Left out of the daily email',
    optional: true,
  },
  waitingFirstRead: {
    type: 'boolean',
    description: "The first read isn't done yet",
    optional: true,
  },
  unavailable: {
    type: 'boolean',
    description: "The page can't be read any more",
    optional: true,
  },
  unreadSignals: {
    type: 'number',
    description: 'Signals found since the account last looked',
    optional: true,
  },
  latestSignal: {
    type: 'object',
    description: 'The latest signal found on the page, if any',
    optional: true,
    properties: OHSPOTTED_SIGNAL_OUTPUT_PROPERTIES,
  },
  lastReadAt: {
    type: 'string',
    description: 'When the page was last read',
    optional: true,
  },
  addedAt: {
    type: 'string',
    description: 'When it was added to the list',
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export interface OhSpottedFollowPageParams {
  apiKey: string
  url: string
}

export interface OhSpottedFollowPageResponse extends ToolResponse {
  output: OhSpottedPage
}

export interface OhSpottedListPagesParams {
  apiKey: string
  url?: string
  kind?: string
  page?: number
  limit?: number
}

export interface OhSpottedListPagesResponse extends ToolResponse {
  output: {
    pages: OhSpottedPage[]
    total: number | null
    page: number | null
  }
}

export interface OhSpottedGetPageParams {
  apiKey: string
  pageId: string
}

export interface OhSpottedGetPageResponse extends ToolResponse {
  output: OhSpottedPage
}

export interface OhSpottedUpdatePageParams {
  apiKey: string
  pageId: string
  paused?: boolean
  muted?: boolean
  seen?: boolean
}

export interface OhSpottedUpdatePageResponse extends ToolResponse {
  output: OhSpottedPage
}

export interface OhSpottedUnfollowPageParams {
  apiKey: string
  pageId: string
}

export interface OhSpottedUnfollowPageResponse extends ToolResponse {
  output: {
    deleted: boolean | null
    pageId: string | null
  }
}

export interface OhSpottedGetPageSignalsParams {
  apiKey: string
  pageId: string
  limit?: number
  unread?: boolean
}

export interface OhSpottedListSignalsParams {
  apiKey: string
  limit?: number
  unread?: boolean
}

export interface OhSpottedSignalsResponse extends ToolResponse {
  output: {
    signals: OhSpottedSignal[]
    unreadTotal: number | null
  }
}

export interface OhSpottedMarkSignalsSeenParams {
  apiKey: string
}

export interface OhSpottedMarkSignalsSeenResponse extends ToolResponse {
  output: {
    seen: boolean | null
    unreadTotal: number | null
  }
}
