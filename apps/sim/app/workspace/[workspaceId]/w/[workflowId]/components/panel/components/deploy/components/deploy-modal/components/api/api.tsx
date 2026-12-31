'use client'

import { useMemo, useState } from 'react'
import {
  Button,
  ChipButtonGroup,
  ChipButtonGroupItem,
  Code,
  Combobox,
  Label,
  Skeleton,
  Tooltip,
} from '@sim/emcn'
import { Check, Clipboard } from '@sim/emcn/icons'
import {
  AGENT_STREAM_PROTOCOL_HEADER_LABEL,
  AGENT_STREAM_PROTOCOL_V1,
} from '@/lib/workflows/streaming/agent-stream-protocol'
import type { OutputWorkflowState } from '@/lib/workflows/streaming/nested-output-options'
import { resolveOutputSelectorsLeniently } from '@/lib/workflows/streaming/resolve-output-selectors'
import { OutputSelect } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/chat/components/output-select/output-select'
import { useWorkflowStore } from '@/stores/workflows/workflow/store'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const NO_LIVE_STATE: OutputWorkflowState = { blocks: {}, edges: [] }

interface WorkflowDeploymentInfo {
  isDeployed: boolean
  deployedAt?: string
  apiKey: string
  endpoint: string
  exampleCommand: string
  needsRedeployment: boolean
  isPublicApi?: boolean
}

interface ApiDeployProps {
  workflowId: string | null
  deploymentInfo: WorkflowDeploymentInfo | null
  /** The live version, which is what the API checks a public caller's selection against. */
  deployedState?: WorkflowState | null
  isLoading: boolean
  needsRedeployment: boolean
  getInputFormatExample: (includeStreaming?: boolean) => string
  selectedStreamingOutputs: string[]
  onSelectedStreamingOutputsChange: (outputs: string[]) => void
}

type AsyncExampleType = 'execute' | 'status' | 'rate-limits'
type CodeLanguage = 'curl' | 'python' | 'javascript' | 'typescript'

type CopiedState = {
  sync: boolean
  stream: boolean
  async: boolean
}

const LANGUAGE_LABELS: Record<CodeLanguage, string> = {
  curl: 'cURL',
  python: 'Python',
  javascript: 'JavaScript',
  typescript: 'TypeScript',
}

const LANGUAGE_SYNTAX: Record<CodeLanguage, 'python' | 'javascript' | 'json'> = {
  curl: 'javascript',
  python: 'python',
  javascript: 'javascript',
  typescript: 'javascript',
}

export function ApiDeploy({
  workflowId,
  deploymentInfo,
  deployedState,
  isLoading,
  needsRedeployment,
  getInputFormatExample,
  selectedStreamingOutputs,
  onSelectedStreamingOutputsChange,
}: ApiDeployProps) {
  const [asyncExampleType, setAsyncExampleType] = useState<AsyncExampleType>('execute')
  const [language, setLanguage] = useState<CodeLanguage>('curl')
  const [copied, setCopied] = useState<CopiedState>({
    sync: false,
    stream: false,
    async: false,
  })

  const info = deploymentInfo ? { ...deploymentInfo, needsRedeployment } : null
  const publicState = info?.isPublicApi ? (deployedState ?? NO_LIVE_STATE) : undefined

  /**
   * Thinking and tool frames come off the block's stream sink, independent of
   * `selectedOutputs`, so the presence of an Agent block is what decides
   * whether these flags can do anything.
   */
  const blocks = useWorkflowStore((state) => state.blocks)
  const hasAgentBlock = useMemo(
    () => Object.values(blocks).some((block) => block.type === 'agent'),
    [blocks]
  )

  const getBaseEndpoint = () => {
    if (!info) return ''
    return info.endpoint.replace(info.apiKey, '$SIM_API_KEY')
  }

  const getPayloadObject = (): Record<string, unknown> => {
    const inputExample = getInputFormatExample ? getInputFormatExample(false) : ''
    const match = inputExample.match(/-d\s*'([\s\S]*)'/)
    if (match) {
      return JSON.parse(match[1]) as Record<string, unknown>
    }
    return { input: {} }
  }

  const getStreamPayloadObject = (): Record<string, unknown> => {
    const payload: Record<string, unknown> = { ...getPayloadObject(), stream: true }
    /** An output picked before access became public may be one the API refuses. */
    const refused = publicState
      ? resolveOutputSelectorsLeniently({
          selectedOutputs: selectedStreamingOutputs,
          currentBlocks: publicState.blocks,
          publicAccess: { edges: publicState.edges },
        }).rejected.map(({ selector }) => selector)
      : []
    const selectedOutputs = selectedStreamingOutputs.filter(
      (selector) => !refused.includes(selector)
    )
    if (selectedOutputs.length > 0) {
      payload.selectedOutputs = selectedOutputs
    }
    /** Paired with the protocol header, which the API requires alongside them. */
    if (hasAgentBlock) {
      payload.includeThinking = true
      payload.includeToolCalls = true
    }
    return payload
  }

  const getSyncCommand = (): string => {
    if (!info) return ''
    const endpoint = getBaseEndpoint()
    const payload = getPayloadObject()
    const isPublic = info.isPublicApi

    switch (language) {
      case 'curl':
        return `curl -X POST \\
${isPublic ? '' : '  -H "X-API-Key: $SIM_API_KEY" \\\n'}  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(payload)}' \\
  ${endpoint}`

      case 'python':
        return `import os
import requests

response = requests.post(
    "${endpoint}",
    headers={
${isPublic ? '' : '        "X-API-Key": os.environ.get("SIM_API_KEY"),\n'}        "Content-Type": "application/json"
    },
    json=${JSON.stringify(payload, null, 4).replace(/\n/g, '\n    ')}
)

print(response.json())`

      case 'javascript':
        return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
${isPublic ? '' : '    "X-API-Key": process.env.SIM_API_KEY,\n'}    "Content-Type": "application/json"
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const data = await response.json();
console.log(data);`

      case 'typescript':
        return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
${isPublic ? '' : '    "X-API-Key": process.env.SIM_API_KEY,\n'}    "Content-Type": "application/json"
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const data: Record<string, unknown> = await response.json();
console.log(data);`

      default:
        return ''
    }
  }

  const getStreamCommand = (): string => {
    if (!info) return ''
    const endpoint = getBaseEndpoint()
    const payload = getStreamPayloadObject()
    const isPublic = info.isPublicApi
    /** Required whenever the payload asks for agent-event frames. */
    const protocol = hasAgentBlock
      ? {
          curl: `  -H "${AGENT_STREAM_PROTOCOL_HEADER_LABEL}: ${AGENT_STREAM_PROTOCOL_V1}" \\\n`,
          python: `        "${AGENT_STREAM_PROTOCOL_HEADER_LABEL}": "${AGENT_STREAM_PROTOCOL_V1}",\n`,
          js: `    "${AGENT_STREAM_PROTOCOL_HEADER_LABEL}": "${AGENT_STREAM_PROTOCOL_V1}",\n`,
        }
      : { curl: '', python: '', js: '' }

    switch (language) {
      case 'curl':
        return `curl -X POST \\
${isPublic ? '' : '  -H "X-API-Key: $SIM_API_KEY" \\\n'}${protocol.curl}  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(payload)}' \\
  ${endpoint}`

      case 'python':
        return `import os
import requests

response = requests.post(
    "${endpoint}",
    headers={
${isPublic ? '' : '        "X-API-Key": os.environ.get("SIM_API_KEY"),\n'}${protocol.python}        "Content-Type": "application/json"
    },
    json=${JSON.stringify(payload, null, 4).replace(/\n/g, '\n    ')},
    stream=True
)

for line in response.iter_lines():
    if line:
        print(line.decode("utf-8"))`

      case 'javascript':
        return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
${isPublic ? '' : '    "X-API-Key": process.env.SIM_API_KEY,\n'}${protocol.js}    "Content-Type": "application/json"
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const reader = response.body.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  console.log(decoder.decode(value));
}`

      case 'typescript':
        return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
${isPublic ? '' : '    "X-API-Key": process.env.SIM_API_KEY,\n'}${protocol.js}    "Content-Type": "application/json"
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const reader = response.body!.getReader();
const decoder = new TextDecoder();

while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  console.log(decoder.decode(value));
}`

      default:
        return ''
    }
  }

  const getAsyncCommand = (): string => {
    if (!info) return ''
    if (info.isPublicApi) throw new Error('Async execution requires an API key')
    const endpoint = getBaseEndpoint()
    const v2WorkflowPrefix = '/api/v2/workflows/'
    if (!endpoint.includes(v2WorkflowPrefix) || !endpoint.endsWith('/execute')) {
      throw new Error(`Invalid workflow execution endpoint: ${endpoint}`)
    }
    const baseUrl = endpoint.split(v2WorkflowPrefix)[0]
    const statusEndpoint = `${endpoint.slice(0, -'/execute'.length)}/runs/RUN_ID_FROM_EXECUTION`
    const payload = { ...getPayloadObject(), async: true }

    switch (asyncExampleType) {
      case 'execute':
        switch (language) {
          case 'curl':
            return `curl -X POST \\
  -H "X-API-Key: $SIM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify(payload)}' \\
  ${endpoint}`

          case 'python':
            return `import os
import requests

response = requests.post(
    "${endpoint}",
    headers={
        "X-API-Key": os.environ.get("SIM_API_KEY"),
        "Content-Type": "application/json",
    },
    json=${JSON.stringify(payload, null, 4).replace(/\n/g, '\n    ')}
)

execution = response.json()["data"]
print(execution)`

          case 'javascript':
            return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    "X-API-Key": process.env.SIM_API_KEY,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const { data: execution } = await response.json();
console.log(execution);`

          case 'typescript':
            return `const response = await fetch("${endpoint}", {
  method: "POST",
  headers: {
    "X-API-Key": process.env.SIM_API_KEY,
    "Content-Type": "application/json",
  },
  body: JSON.stringify(${JSON.stringify(payload)})
});

const { data: execution }: { data: { runId: string; statusUrl: string } } = await response.json();
console.log(execution);`

          default:
            return ''
        }

      case 'status':
        switch (language) {
          case 'curl':
            return `curl -H "X-API-Key: $SIM_API_KEY" \\
  "${statusEndpoint}?includeOutput=true"`

          case 'python':
            return `import os
import requests

response = requests.get(
    "${statusEndpoint}",
    params={"includeOutput": "true"},
    headers={"X-API-Key": os.environ.get("SIM_API_KEY")}
)

status = response.json()["data"]
print(status)`

          case 'javascript':
            return `const response = await fetch(
  "${statusEndpoint}?includeOutput=true",
  {
    headers: { "X-API-Key": process.env.SIM_API_KEY }
  }
);

const { data: status } = await response.json();
console.log(status);`

          case 'typescript':
            return `const response = await fetch(
  "${statusEndpoint}?includeOutput=true",
  {
    headers: { "X-API-Key": process.env.SIM_API_KEY }
  }
);

const { data: status }: { data: Record<string, unknown> } = await response.json();
console.log(status);`

          default:
            return ''
        }

      case 'rate-limits':
        switch (language) {
          case 'curl':
            return `curl -H "X-API-Key: $SIM_API_KEY" \\
  ${baseUrl}/api/users/me/usage-limits`

          case 'python':
            return `import os
import requests

response = requests.get(
    "${baseUrl}/api/users/me/usage-limits",
    headers={"X-API-Key": os.environ.get("SIM_API_KEY")}
)

limits = response.json()
print(limits)`

          case 'javascript':
            return `const response = await fetch(
  "${baseUrl}/api/users/me/usage-limits",
  {
    headers: { "X-API-Key": process.env.SIM_API_KEY }
  }
);

const limits = await response.json();
console.log(limits);`

          case 'typescript':
            return `const response = await fetch(
  "${baseUrl}/api/users/me/usage-limits",
  {
    headers: { "X-API-Key": process.env.SIM_API_KEY }
  }
);

const limits: Record<string, unknown> = await response.json();
console.log(limits);`

          default:
            return ''
        }

      default:
        return ''
    }
  }

  const handleCopy = (key: keyof CopiedState, value: string) => {
    navigator.clipboard.writeText(value)
    setCopied((prev) => ({ ...prev, [key]: true }))
    setTimeout(() => setCopied((prev) => ({ ...prev, [key]: false })), 2000)
  }

  if (isLoading || !info) {
    return (
      <div className='space-y-4'>
        <div>
          <Skeleton className='mb-[6.5px] h-[16px] w-[62px]' />
          <Skeleton className='h-[28px] w-[260px] rounded-sm' />
        </div>
        <div>
          <Skeleton className='mb-[6.5px] h-[16px] w-[90px]' />
          <Skeleton className='h-[120px] w-full rounded-sm' />
        </div>
        <div>
          <Skeleton className='mb-[6.5px] h-[16px] w-[180px]' />
          <Skeleton className='h-[160px] w-full rounded-sm' />
        </div>
      </div>
    )
  }

  return (
    <div className='space-y-4'>
      <div>
        <div className='mb-[6.5px] flex items-center justify-between'>
          <Label className='block pl-0.5 text-small'>Language</Label>
        </div>
        <ChipButtonGroup value={language} onValueChange={(val) => setLanguage(val as CodeLanguage)}>
          {(Object.keys(LANGUAGE_LABELS) as CodeLanguage[]).map((lang) => (
            <ChipButtonGroupItem key={lang} value={lang}>
              {LANGUAGE_LABELS[lang]}
            </ChipButtonGroupItem>
          ))}
        </ChipButtonGroup>
      </div>

      <div>
        <div className='mb-[6.5px] flex items-center justify-between'>
          <Label className='block pl-0.5 text-small'>Run workflow</Label>
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Button
                variant='ghost'
                onClick={() => handleCopy('sync', getSyncCommand())}
                aria-label='Copy command'
                iconPadding='md'
                className='-my-1.5'
              >
                {copied.sync ? <Check className='size-3' /> : <Clipboard className='size-3' />}
              </Button>
            </Tooltip.Trigger>
            <Tooltip.Content>
              <span>{copied.sync ? 'Copied' : 'Copy'}</span>
            </Tooltip.Content>
          </Tooltip.Root>
        </div>
        <Code.Viewer
          code={getSyncCommand()}
          language={LANGUAGE_SYNTAX[language]}
          wrapText
          className='min-h-0! rounded-sm border border-[var(--border-1)]'
        />
      </div>

      <div>
        <div className='mb-[6.5px] flex items-center justify-between'>
          <Label className='block pl-0.5 text-small'>Run workflow (stream response)</Label>
          <div className='flex items-center gap-1.5'>
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <Button
                  variant='ghost'
                  onClick={() => handleCopy('stream', getStreamCommand())}
                  aria-label='Copy command'
                  iconPadding='md'
                  className='-my-1.5'
                >
                  {copied.stream ? <Check className='size-3' /> : <Clipboard className='size-3' />}
                </Button>
              </Tooltip.Trigger>
              <Tooltip.Content>
                <span>{copied.stream ? 'Copied' : 'Copy'}</span>
              </Tooltip.Content>
            </Tooltip.Root>
            <OutputSelect
              workflowId={workflowId}
              selectedOutputs={selectedStreamingOutputs}
              onOutputSelect={onSelectedStreamingOutputsChange}
              placeholder='Select outputs'
              publicState={publicState}
              valueMode='label'
              align='end'
            />
          </div>
        </div>
        <Code.Viewer
          code={getStreamCommand()}
          language={LANGUAGE_SYNTAX[language]}
          wrapText
          className='min-h-0! rounded-sm border border-[var(--border-1)]'
        />
      </div>

      {!info.isPublicApi && (
        <div>
          <div className='mb-[6.5px] flex items-center justify-between'>
            <Label className='block pl-0.5 text-small'>Run workflow (async)</Label>
            <div className='flex items-center gap-1.5'>
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <Button
                    variant='ghost'
                    onClick={() => handleCopy('async', getAsyncCommand())}
                    aria-label='Copy command'
                    iconPadding='md'
                    className='-my-1.5'
                  >
                    {copied.async ? <Check className='size-3' /> : <Clipboard className='size-3' />}
                  </Button>
                </Tooltip.Trigger>
                <Tooltip.Content>
                  <span>{copied.async ? 'Copied' : 'Copy'}</span>
                </Tooltip.Content>
              </Tooltip.Root>
              <Combobox
                size='sm'
                className='w-fit! min-w-[100px] rounded-md px-[9px] py-0.5!'
                options={[
                  { label: 'Start execution', value: 'execute' },
                  { label: 'Check status', value: 'status' },
                  { label: 'Usage limits', value: 'rate-limits' },
                ]}
                value={asyncExampleType}
                onChange={(value) => setAsyncExampleType(value as AsyncExampleType)}
                align='end'
                dropdownWidth={160}
              />
            </div>
          </div>
          <Code.Viewer
            code={getAsyncCommand()}
            language={LANGUAGE_SYNTAX[language]}
            wrapText
            className='min-h-0! rounded-sm border border-[var(--border-1)]'
          />
        </div>
      )}
    </div>
  )
}
