/**
 * @vitest-environment jsdom
 */

import { act, type ReactNode } from 'react'
import { emcnIconsMock } from '@sim/testing/mocks/emcn-icons.mock'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

/**
 * Every input the sub-block renderer can pick renders the same probe, so an
 * assertion can read back whether the renderer forwarded `config.password` and
 * the field's required state for a given sub-block type.
 */
const { stubInput } = vi.hoisted(() => {
  const stubInput =
    (name: string) =>
    ({ password, required }: { password?: boolean; required?: boolean }) => (
      <div
        data-input={name}
        data-password={password ? 'on' : 'off'}
        data-required={required ? 'on' : 'off'}
      />
    )
  return { stubInput }
})

vi.mock('@sim/emcn', () => ({
  ...emcnMock,
  Button: ({ children }: { children?: ReactNode }) => <button type='button'>{children}</button>,
  Input: () => null,
  Label: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
}))

vi.mock('@sim/emcn/icons', () => emcnIconsMock)

vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components',
  () => ({
    CheckboxList: stubInput('checkbox-list'),
    Code: stubInput('code'),
    ComboBox: stubInput('combobox'),
    ConditionInput: stubInput('condition-input'),
    CredentialSelector: stubInput('credential-selector'),
    DocumentTagEntry: stubInput('document-tag-entry'),
    Dropdown: stubInput('dropdown'),
    EvalInput: stubInput('eval-input'),
    FileUpload: stubInput('file-upload'),
    FilterBuilder: stubInput('filter-builder'),
    GroupedCheckboxList: stubInput('grouped-checkbox-list'),
    InputFormat: stubInput('input-format'),
    InputMapping: stubInput('input-mapping'),
    KnowledgeBaseSelector: stubInput('knowledge-base-selector'),
    KnowledgeTagFilters: stubInput('knowledge-tag-filters'),
    LongInput: stubInput('long-input'),
    McpDynamicArgs: stubInput('mcp-dynamic-args'),
    McpServerSelector: stubInput('mcp-server-selector'),
    McpToolSelector: stubInput('mcp-tool-selector'),
    MessagesInput: stubInput('messages-input'),
    ResponseFormat: stubInput('response-format'),
    ScheduleInfo: stubInput('schedule-info'),
    SelectorInput: stubInput('selector-input'),
    ShortInput: stubInput('short-input'),
    SkillInput: stubInput('skill-input'),
    SliderInput: stubInput('slider-input'),
    SortBuilder: stubInput('sort-builder'),
    Switch: stubInput('switch'),
    Table: stubInput('table'),
    TableSelector: stubInput('table-selector'),
    Text: stubInput('text'),
    TimeInput: stubInput('time-input'),
    ToolInput: stubInput('tool-input'),
    VariablesInput: stubInput('variables-input'),
    WorkflowSelectorInput: stubInput('workflow-selector'),
  })
)

vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/modal-registry',
  () => ({ MODAL_REGISTRY: {} })
)

vi.mock(
  '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-depends-on-gate',
  () => ({ useDependsOnGate: () => ({ finalDisabled: false }) })
)

vi.mock('@/hooks/use-webhook-management', () => ({
  useWebhookManagement: () => ({ webhookUrl: null }),
}))

import { WorkflowScopeProvider } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { PASSWORD_MASKED_SUBBLOCK_TYPES } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/password-mask'
import { SubBlock } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/sub-block'
import type { SubBlockConfig } from '@/blocks/types'

function subBlockTree(config: SubBlockConfig, subBlockValues?: Record<string, { value: unknown }>) {
  return (
    <WorkflowScopeProvider workspaceId='workspace-1' workflowId='workflow-1'>
      <SubBlock blockId='block-1' config={config} subBlockValues={subBlockValues} />
    </WorkflowScopeProvider>
  )
}

function renderSubBlock(config: SubBlockConfig) {
  return renderToStaticMarkup(subBlockTree(config))
}

describe('SubBlock password forwarding', () => {
  it.each(PASSWORD_MASKED_SUBBLOCK_TYPES)('forwards password to the %s renderer', (type) => {
    const html = renderSubBlock({
      id: 'secret',
      title: 'Secret',
      type,
      password: true,
      columns: ['Key', 'Value'],
    })

    expect(html).toContain('data-password="on"')
  })
})

describe('SubBlock conditional requirement', () => {
  it('re-renders when a sibling value makes the field required', () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    const root = createRoot(container)
    const config: SubBlockConfig = {
      id: 'endpoint',
      title: 'Endpoint',
      type: 'short-input',
      required: { field: 'mode', value: 'custom' },
    }
    const requiredState = () =>
      container.querySelector('[data-input="short-input"]')?.getAttribute('data-required')

    act(() =>
      root.render(subBlockTree(config, { mode: { value: 'default' }, endpoint: { value: '' } }))
    )
    expect(requiredState()).toBe('off')

    act(() =>
      root.render(subBlockTree(config, { mode: { value: 'custom' }, endpoint: { value: '' } }))
    )
    expect(requiredState()).toBe('on')

    act(() => root.unmount())
  })
})
