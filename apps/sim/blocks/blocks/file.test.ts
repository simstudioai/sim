import { describe, expect, it } from 'vitest'
import { fileManageWriteBodySchema } from '@/lib/api/contracts/tools/file'
import { classifyFailure } from '@/lib/core/errors/failure-log'
import { FileV4Block, FileV5Block } from '@/blocks/blocks/file'
import type { BlockConfig } from '@/blocks/types'
import { fileWriteTool } from '@/tools/file/write'

/** A File block's `tools.config.params` mapper, which every version defines. */
function paramsMapper(block: BlockConfig) {
  const mapper = block.tools.config?.params
  if (!mapper) throw new Error(`${block.type} defines no tools.config.params`)
  return mapper
}

describe('FileV4Block', () => {
  const buildParams = paramsMapper(FileV4Block)

  it('rejects inline content for fetch', () => {
    expect(() =>
      buildParams({
        operation: 'file_fetch',
        fileUrl: '\u0001\u0002raw jpeg bytes',
      })
    ).toThrow('File URL must be a valid http or https URL')
  })

  it('rejects data URLs for fetch', () => {
    expect(() =>
      buildParams({
        operation: 'file_fetch',
        fileUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD',
      })
    ).toThrow('File URL must use http or https')
  })
})

describe('FileV5Block', () => {
  const buildParams = paramsMapper(FileV5Block)

  /**
   * The File write input a File block sends: GenericBlockHandler forwards the block's raw inputs
   * with its params mapping applied on top, so a key the mapping omits still reaches the tool raw.
   */
  function writeRequest(inputs: Record<string, unknown>) {
    const forwarded: Parameters<typeof fileWriteTool.operation.input>[0] = {
      ...inputs,
      ...buildParams(inputs),
    }
    return fileWriteTool.operation.input(forwarded)
  }

  it.each([
    [null, null],
    ['', null],
    [undefined, undefined],
    ['', 'image/png'],
  ])(
    'writes a produced file with blank content %s and MIME override %s',
    (content, contentType) => {
      const file = {
        id: 'file_execution-output',
        name: 'test-card-160x90.png',
        url: '/api/files/serve/execution-output.png',
        key: 'execution/workspace-1/workflow-1/run-1/output.png',
        context: 'execution',
        type: 'image/png',
        size: 514,
      }
      const inputs = {
        operation: 'file_write',
        fileName: 'test-card-160x90.png',
        writeFolderRef: '/Media%20Studio%20Tests',
        writeFileInput: file,
        content,
        contentType,
        overwrite: false,
        _context: { workspaceId: 'workspace-1' },
      }
      const parsed = fileManageWriteBodySchema.parse(writeRequest(inputs))
      expect(parsed.fileInput).toEqual(file)
      expect(parsed.content).toBeUndefined()
      expect(parsed.contentType).toBe(contentType ?? undefined)
      expect(parsed.folderPath).toBe('/Media%20Studio%20Tests')
    }
  )

  it('preserves empty text writes and rejects a file combined with nonempty text', () => {
    const text = { operation: 'file_write', fileName: 'empty.txt', content: '', contentType: null }
    const parsed = fileManageWriteBodySchema.parse(writeRequest(text))
    expect(parsed.content).toBe('')
    expect(parsed.fileInput).toBeUndefined()
    const both = { ...text, content: 'conflict', writeFileInput: { id: 'file-output' } }
    expect(fileManageWriteBodySchema.safeParse(writeRequest(both)).success).toBe(false)
  })

  it.each([
    [null, undefined],
    ['base64', 'base64'],
  ])('sends a Content Encoding of %s to the write as %s', (encoding, expected) => {
    const inputs = { operation: 'file_write', fileName: 'a.docx', content: 'UEsDBA==', encoding }
    const parsed = fileManageWriteBodySchema.parse(writeRequest(inputs))
    expect(parsed.encoding).toBe(expected)
    expect(parsed.content).toBe('UEsDBA==')
  })

  it('refuses a Content Encoding the write does not know instead of storing the content as text', () => {
    const inputs = {
      operation: 'file_write',
      fileName: 'a.docx',
      content: 'UEsDBA==',
      encoding: 'binary',
    }
    expect(fileManageWriteBodySchema.safeParse(writeRequest(inputs)).success).toBe(false)
  })

  it('rejects invalid non-string MIME values at the existing contract', () => {
    const inputs = {
      operation: 'file_write',
      fileName: 'note.txt',
      content: 'keep this text',
      contentType: 42,
    }
    expect(fileManageWriteBodySchema.safeParse(writeRequest(inputs)).success).toBe(false)
  })

  it('keeps the builder-configured search limit as a fixed hard cap', () => {
    expect(
      buildParams({
        operation: 'file_search',
        query: '',
        maxResults: '25',
      })
    ).toEqual({ query: '', mode: 'regex', maxResults: 25 })

    const query = FileV5Block.subBlocks.find((subBlock) => subBlock.id === 'query')
    const mode = FileV5Block.subBlocks.find((subBlock) => subBlock.id === 'mode')
    const maxResults = FileV5Block.subBlocks.find((subBlock) => subBlock.id === 'maxResults')
    expect(query?.paramVisibility).toBe('user-or-llm')
    expect(mode?.paramVisibility).toBe('user-only')
    expect(maxResults?.paramVisibility).toBe('user-only')
    expect(query?.canonicalParamId).toBeUndefined()
    expect(maxResults?.canonicalParamId).toBeUndefined()
    expect(maxResults?.value?.({})).toBe('50')
    expect(mode?.value?.({})).toBe('regex')
  })

  it.each([
    [undefined, 'regex'],
    ['exact', 'exact'],
    ['regex', 'regex'],
    ['glob', 'regex'],
  ])('resolves the builder-configured match mode %s to %s', (mode, expected) => {
    expect(buildParams({ operation: 'file_search', query: 'needle', mode })).toMatchObject({
      mode: expected,
    })
  })

  it.each(['10.5', '10results', '0', '201'])(
    'rejects invalid builder-configured search cap %s',
    (maxResults) => {
      expect(() =>
        buildParams({
          operation: 'file_search',
          query: 'needle',
          maxResults,
        })
      ).toThrow('Maximum Results must be an integer between 1 and 200')
    }
  )

  it('resolves canonical IDs for get content', () => {
    expect(
      buildParams({
        operation: 'file_get_content',
        getContentInput: '["file-1","file-2"]',
        _context: { workspaceId: 'workspace-1' },
      })
    ).toEqual({
      fileId: ['file-1', 'file-2'],
      workspaceId: 'workspace-1',
    })
  })

  it("throws an author's mistake when neither a file nor a folder is provided for get content", () => {
    let error: unknown
    try {
      buildParams({ operation: 'file_get_content' })
    } catch (caught) {
      error = caught
    }
    expect(error).toMatchObject({ message: 'File or folder is required for get content' })
    expect(classifyFailure(error)).toBe('user')
  })

  it('maps manage sharing to public access for a canonical file ID', () => {
    expect(
      buildParams({
        operation: 'file_manage_sharing',
        shareInput: 'file-1',
        shareVisibility: 'public',
        _context: { workspaceId: 'workspace-1' },
      })
    ).toEqual({
      fileId: 'file-1',
      isActive: true,
      authType: 'public',
      password: undefined,
      allowedEmails: undefined,
      workspaceId: 'workspace-1',
    })
  })

  it('rejects multiple file IDs for manage sharing', () => {
    expect(() =>
      buildParams({
        operation: 'file_manage_sharing',
        shareInput: '["file-1","file-2"]',
        shareVisibility: 'public',
        _context: { workspaceId: 'workspace-1' },
      })
    ).toThrow('Manage Sharing accepts a single file at a time')
  })

  describe('on a tool call, where the operation arrives only in context', () => {
    it('sends the file picked on a Get Content row', () => {
      expect(
        FileV5Block.tools.config?.params?.(
          { getContentInput: 'file-1', offset: 5 },
          { operation: 'file_get_content' }
        )
      ).toEqual({ fileId: ['file-1'], workspaceId: undefined })
    })

    it('keeps the model folder the canonical pass republished as folderRef on write', () => {
      expect(
        FileV5Block.tools.config?.params?.(
          { fileName: 'notes.md', content: 'hi', folderRef: '/Reports' },
          { operation: 'file_write' }
        )
      ).toMatchObject({ fileName: 'notes.md', folderPath: '/Reports', content: 'hi' })
    })

    it('moves the model-named folder under the destination parent the row pins', () => {
      expect(
        FileV5Block.tools.config?.params?.(
          { destinationParentRef: '/Archive', path: '/Reports/Q1', destinationPath: '/Other/Q1' },
          { operation: 'file_update_folder' }
        )
      ).toMatchObject({ path: '/Reports/Q1', destinationPath: '/Archive/Q1' })
    })

    it('creates the model-named folder under the parent the row pins', () => {
      expect(
        FileV5Block.tools.config?.params?.(
          { createParentRef: '/Reports', path: '/Other/New' },
          { operation: 'file_create_folder' }
        )
      ).toMatchObject({ path: '/Reports/New' })
    })

    it('keeps the model path for Create Folder when the row pins no parent', () => {
      expect(
        FileV5Block.tools.config?.params?.(
          { path: '/Other/New' },
          { operation: 'file_create_folder' }
        )
      ).toMatchObject({ path: '/Other/New' })
    })

    /** The tool-call executor spreads the mapper result over the merged row and model params. */
    const toolCallRequest = (params: Record<string, unknown>, operation: string) => ({
      ...params,
      ...FileV5Block.tools.config?.params?.(params, { operation }),
    })

    it('sends only the row folder on Append when the model also names folderPaths', () => {
      const request = toolCallRequest(
        {
          folderScopeRef: '/Reports',
          fileName: 'notes.md',
          content: 'x',
          folderPaths: ['/Reports'],
        },
        'file_append'
      )
      expect(request).toMatchObject({ fileName: 'notes.md', folderPath: '/Reports', content: 'x' })
      expect(request.folderPaths).toBeUndefined()
    })

    it('sends only the model folderPath on Edit when the model names both folder args', () => {
      const request = toolCallRequest(
        { fileName: 'notes.md', content: 'x', folderRef: '/Reports', folderPaths: ['/Other'] },
        'file_edit'
      )
      expect(request).toMatchObject({ fileName: 'notes.md', folderPath: '/Reports' })
      expect(request.folderPaths).toBeUndefined()
    })

    it('keeps the model folderPaths on Append when the row pins no folder', () => {
      const request = toolCallRequest(
        { fileName: 'notes.md', content: 'x', folderPaths: ['/Reports', '/Archive'] },
        'file_append'
      )
      expect(request.folderPaths).toEqual(['/Reports', '/Archive'])
      expect(request.folderPath).toBeUndefined()
    })
  })
})
