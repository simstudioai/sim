import { describe, expect, it } from 'vitest'
import { resolveOutputSelectors } from '@/lib/workflows/streaming/resolve-output-selectors'

const ROOT_BLOCK_ID = '11111111-1111-4111-8111-111111111111'
const CHILD_WORKFLOW_ID = '22222222-2222-4222-8222-222222222222'

function block(id: string, name: string) {
  return {
    id,
    type: 'agent',
    name,
    subBlocks: {},
    position: { x: 0, y: 0 },
    outputs: {},
    enabled: true,
  }
}

describe('resolveOutputSelectors', () => {
  it('resolves current names and defers child names to the authorized child loader', () => {
    expect(
      resolveOutputSelectors({
        selectedOutputs: [
          'rootagent.result.text',
          `${CHILD_WORKFLOW_ID}.answer_writer.result.text`,
        ],
        currentBlocks: { [ROOT_BLOCK_ID]: block(ROOT_BLOCK_ID, 'Root Agent') },
      })
    ).toEqual([`${ROOT_BLOCK_ID}_result.text`, `${CHILD_WORKFLOW_ID}.answer%5Fwriter_result.text`])
  })

  it('rejects invocation-scoped slash selectors', () => {
    expect(() =>
      resolveOutputSelectors({
        selectedOutputs: ['workflow-block/agent.content'],
        currentBlocks: { [ROOT_BLOCK_ID]: block(ROOT_BLOCK_ID, 'Root Agent') },
      })
    ).toThrow('Invalid output selector')
  })

  it('uses referenced workflow IDs even when the ID is not UUID-shaped', () => {
    const invocation = {
      ...block('invoke', 'Research'),
      type: 'workflow_input',
      subBlocks: { workflowId: { value: 'child-workflow' } },
    }

    expect(
      resolveOutputSelectors({
        selectedOutputs: ['child-workflow.writer.content'],
        currentBlocks: { invoke: invocation },
      })
    ).toEqual(['child-workflow.writer_content'])
  })

  it('does not reinterpret an unknown root block name as a child workflow', () => {
    expect(() =>
      resolveOutputSelectors({
        selectedOutputs: ['missing.result.text'],
        currentBlocks: { [ROOT_BLOCK_ID]: block(ROOT_BLOCK_ID, 'Root Agent') },
      })
    ).toThrow(
      'Unknown block "missing" in selector "missing.result.text". Available blocks: Root Agent'
    )
  })

  it('names every available block when a selector head matches none, in either name form', () => {
    const OTHER_BLOCK_ID = '33333333-3333-4333-8333-333333333333'
    const currentBlocks = {
      [ROOT_BLOCK_ID]: block(ROOT_BLOCK_ID, 'Root Agent'),
      [OTHER_BLOCK_ID]: block(OTHER_BLOCK_ID, 'Start'),
    }

    expect(() =>
      resolveOutputSelectors({ selectedOutputs: ['Agent 2.content'], currentBlocks })
    ).toThrow(
      'Unknown block "Agent 2" in selector "Agent 2.content". Available blocks: Root Agent, Start'
    )
    expect(
      resolveOutputSelectors({
        selectedOutputs: ['Root Agent.content', 'rootagent.content', OTHER_BLOCK_ID],
        currentBlocks,
      })
    ).toEqual([`${ROOT_BLOCK_ID}_content`, `${ROOT_BLOCK_ID}_content`, OTHER_BLOCK_ID])
  })

  it('keeps the resolver error for an ambiguous name rather than calling it unknown', () => {
    const OTHER_BLOCK_ID = '33333333-3333-4333-8333-333333333333'

    expect(() =>
      resolveOutputSelectors({
        selectedOutputs: ['agent.content'],
        currentBlocks: {
          [ROOT_BLOCK_ID]: block(ROOT_BLOCK_ID, 'Agent'),
          [OTHER_BLOCK_ID]: block(OTHER_BLOCK_ID, 'agent'),
        },
      })
    ).toThrow('Selected output block does not resolve: agent')
  })
})

describe('resolveOutputSelectors for an anonymous caller', () => {
  const FETCH_ID = '44444444-4444-4444-8444-444444444444'
  const ANSWER_ID = '55555555-5555-4555-8555-555555555555'
  const RESPONSE_ID = '66666666-6666-4666-8666-666666666666'
  const LOOP_ID = '77777777-7777-4777-8777-777777777777'
  const fetchBlock = block(FETCH_ID, 'Fetch')
  const answerBlock = block(ANSWER_ID, 'Answer')
  const responseBlock = { ...block(RESPONSE_ID, 'Reply'), type: 'response' }
  const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target })
  const refusal = (selector: string) =>
    `"${selector}" is not an output this public workflow returns. Select an output of its Response block, or of its last block when it has none, or use an API key.`

  const linear = {
    currentBlocks: { [FETCH_ID]: fetchBlock, [ANSWER_ID]: answerBlock },
    publicAccess: { edges: [edge(FETCH_ID, ANSWER_ID)] },
  }

  it('selects the last block, which the run returns anyway', () => {
    expect(resolveOutputSelectors({ ...linear, selectedOutputs: ['answer.content'] })).toEqual([
      `${ANSWER_ID}_content`,
    ])
  })

  it.each([
    ['an intermediate block by name', 'fetch.data'],
    ['an intermediate block by ID', FETCH_ID],
    ['an intermediate block in the internal form', `${FETCH_ID}_data`],
    ['a child block sharing the last block ID', `${CHILD_WORKFLOW_ID}.${ANSWER_ID}.content`],
    ['a block that does not exist', 'missing.content'],
    ['a malformed selector', 'fetch//data'],
  ])('refuses %s with the same message, naming no blocks', (_case, selector) => {
    expect(() => resolveOutputSelectors({ ...linear, selectedOutputs: [selector] })).toThrow(
      new Error(refusal(selector))
    )
  })

  it('refuses every other last block once the workflow has a Response block', () => {
    const withResponse = {
      currentBlocks: { ...linear.currentBlocks, [RESPONSE_ID]: responseBlock },
      publicAccess: { edges: [edge(FETCH_ID, ANSWER_ID), edge(FETCH_ID, RESPONSE_ID)] },
    }

    expect(resolveOutputSelectors({ ...withResponse, selectedOutputs: ['reply.data'] })).toEqual([
      `${RESPONSE_ID}_data`,
    ])
    expect(() =>
      resolveOutputSelectors({ ...withResponse, selectedOutputs: ['answer.content'] })
    ).toThrow(refusal('answer.content'))
  })

  it('treats a disabled block as absent, as the executor does', () => {
    const withDisabledResponse = {
      currentBlocks: {
        ...linear.currentBlocks,
        [RESPONSE_ID]: { ...responseBlock, enabled: false },
      },
      publicAccess: { edges: [edge(FETCH_ID, ANSWER_ID), edge(ANSWER_ID, RESPONSE_ID)] },
    }

    expect(
      resolveOutputSelectors({ ...withDisabledResponse, selectedOutputs: ['answer.content'] })
    ).toEqual([`${ANSWER_ID}_content`])
  })

  it('selects a loop that ends the workflow but not the block inside it', () => {
    const endsInLoop = {
      currentBlocks: {
        [LOOP_ID]: { ...block(LOOP_ID, 'Loop'), type: 'loop' },
        [FETCH_ID]: { ...fetchBlock, data: { parentId: LOOP_ID } },
      },
      publicAccess: { edges: [edge(LOOP_ID, FETCH_ID)] },
    }

    expect(resolveOutputSelectors({ ...endsInLoop, selectedOutputs: ['loop.results'] })).toEqual([
      `${LOOP_ID}_results`,
    ])
    expect(() =>
      resolveOutputSelectors({ ...endsInLoop, selectedOutputs: ['fetch.data'] })
    ).toThrow(refusal('fetch.data'))
  })

  it.each([
    ['is missing', LOOP_ID],
    ['is not a loop or parallel', FETCH_ID],
  ])('refuses a block that leads into one whose container %s', (_case, parentId) => {
    const invalidContainer = {
      currentBlocks: {
        [FETCH_ID]: fetchBlock,
        [ANSWER_ID]: { ...answerBlock, data: { parentId } },
      },
      publicAccess: linear.publicAccess,
    }

    expect(() =>
      resolveOutputSelectors({ ...invalidContainer, selectedOutputs: ['fetch.data'] })
    ).toThrow(refusal('fetch.data'))
  })
})
