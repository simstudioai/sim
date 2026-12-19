'use client'

import { type ReactNode, useState } from 'react'
import { Button } from '@sim/emcn/button'
import { CopyButton } from '@sim/emcn/button/copy-button'
import { Collapsible } from '@sim/emcn/collapsible'
import { Icon } from '@sim/emcn/icon'
import { providerMarkIds } from '@sim/emcn/icon/provider-mark-ids.generated'
import { useScrollEdges } from '@sim/emcn/scroll-area/use-scroll-edges'
import { StatusTag } from '@sim/emcn/status'
import { Favicon } from '@/components/favicon/favicon'
import { ToolApproval } from '@/app/(product)/_components/chat/cards/tool-approval'
import styles from '@/app/(product)/_components/chat/message/message.module.css'
import {
  useChatHandlers,
  useChatInteractions,
} from '@/app/(product)/_components/session/chat-runtime'
import type { PlatformTool, PlatformToolStatus } from '@/app/(product)/_lib/data/models/chat'

/** Terminal states other than success read beside the row, so a reader never takes them for done. */
const STATUS_TAG: Partial<
  Record<PlatformToolStatus, { label: string; intent: 'danger' | 'warning' | 'neutral' | 'info' }>
> = {
  executing: { label: 'Running', intent: 'info' },
  error: { label: 'Failed', intent: 'danger' },
  cancelled: { label: 'Stopped', intent: 'neutral' },
  skipped: { label: 'Skipped', intent: 'neutral' },
  rejected: { label: 'Rejected', intent: 'warning' },
  interrupted: { label: 'Interrupted', intent: 'warning' },
}

const PROVIDERS: ReadonlySet<string> = new Set(providerMarkIds)
/** Tools that read the web; one given an address shows that site's icon. */
const WEB_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'web_scrape',
  'web_crawl',
  'browser_navigate',
  'browser_open_url',
  'browser_open_tab',
])

function readParams(input: string | undefined): Record<string, unknown> | undefined {
  if (!input) return undefined
  try {
    const value: unknown = JSON.parse(input)
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

/** The integration an integration tool id belongs to: its longest provider prefix (`google_ads`). */
function integrationOf(toolId: string): string | undefined {
  const words = toolId.split('_')
  for (let count = words.length; count > 0; count--) {
    const candidate = words.slice(0, count).join('_')
    if (PROVIDERS.has(candidate)) return candidate
  }
  return undefined
}

function siteHost(url: unknown): string | null {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null
  try {
    return new URL(url).hostname || null
  } catch {
    return null
  }
}

/** A call's optional leading mark (L519): the integration it used, or the site it read. */
function toolMark(step: PlatformTool): ReactNode {
  const params =
    step.name === 'call_integration_tool' || WEB_TOOLS.has(step.name)
      ? readParams(step.input)
      : undefined
  if (step.name === 'call_integration_tool') {
    const provider = typeof params?.toolId === 'string' ? integrationOf(params.toolId) : undefined
    return provider ? <Icon providerId={provider} /> : null
  }
  if (!WEB_TOOLS.has(step.name)) return null
  return <Favicon host={siteHost(params?.url)} fallback={<Icon name='I041' />} />
}

interface PayloadProps {
  label: string
  copyLabel: string
  text: string
}

/**
 * One side of a call, under the same collapsible activity header as the call itself, so the run,
 * its calls and their payloads read in one type. The box sits on the answer's edges, as a code block
 * does, and copies from its top-right corner; it holds its height while its text scrolls and fades
 * inside it, so the scroll edges never fade the box.
 */
function Payload({ label, copyLabel, text }: PayloadProps) {
  const scroller = useScrollEdges<HTMLPreElement>()
  return (
    <section aria-label={label}>
      <Collapsible label={label} variant='activity' initiallyOpen>
        <div className={styles.payload}>
          <pre ref={scroller} className={styles.payloadText}>
            <code>{text}</code>
          </pre>
          <span className={styles.payloadCopy}>
            <CopyButton label={copyLabel} text={text} />
          </span>
        </div>
      </Collapsible>
    </section>
  )
}

/**
 * One tool call: its mark and title set as a button's icon and label, muted, expanding to the input
 * and response it ran with.
 */
export function ToolCall({ step }: { step: PlatformTool }) {
  const tag = STATUS_TAG[step.status]
  const mark = toolMark(step)
  const expandable = step.input !== undefined || step.output !== undefined || !!step.error
  return (
    <div className={styles.tool} data-status={step.status}>
      {mark && <span className={styles.toolMark}>{mark}</span>}
      <div className={styles.toolBody}>
        {expandable ? (
          <Collapsible label={step.title} variant='activity'>
            <div className={styles.payloads}>
              {step.input !== undefined && (
                <Payload label='Input' copyLabel='Copy tool input' text={step.input} />
              )}
              {step.output !== undefined && (
                <Payload label='Response' copyLabel='Copy tool response' text={step.output} />
              )}
              {step.error && <Payload label='Error' copyLabel='Copy error' text={step.error} />}
            </div>
          </Collapsible>
        ) : (
          <p className={styles.toolTitle}>{step.title}</p>
        )}
      </div>
      {(tag || step.time) && (
        <span className={styles.toolMeta}>
          {tag && <StatusTag label={tag.label} intent={tag.intent} />}
          {step.time && <time>{step.time}</time>}
        </span>
      )}
    </div>
  )
}

function TerminalHandoff({ handoff }: { handoff: NonNullable<PlatformTool['handoff']> }) {
  const { finishTerminalHandoff } = useChatHandlers()
  const [done, setDone] = useState(false)
  return (
    <div className={styles.card}>
      <p>{handoff.reason || 'Sim is waiting for you in the terminal.'}</p>
      <Button
        size='sm'
        disabled={done || !finishTerminalHandoff}
        onClick={() => {
          finishTerminalHandoff?.(handoff.terminalId)
          setDone(true)
        }}
      >
        {done ? 'Handed control back to Sim' : 'Hand control back to Sim'}
      </Button>
    </div>
  )
}

/** A call that holds the turn on a person. It stands apart so collapsing activity cannot hide it. */
export function ToolInteraction({ tool }: { tool: PlatformTool }) {
  const { review } = useChatInteractions()
  if (tool.handoff) return <TerminalHandoff handoff={tool.handoff} />
  if (tool.status !== 'awaiting_approval') return null
  if (review && tool.reviewed) {
    // The review card on this turn owns a proposed action; a call it no longer holds says so.
    if (
      review.status === 'loading' ||
      review.status === 'error' ||
      review.actions.some((action) => action.id === tool.id)
    )
      return null
    return (
      <p className={styles.status} role='status'>
        {`${tool.title} · No longer waiting for review`}
      </p>
    )
  }
  return <ToolApproval tool={tool} />
}
