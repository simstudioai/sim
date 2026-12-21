import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { remoteSandboxMock, remoteSandboxMockFns } from '@sim/testing/mocks/remote-sandbox.mock'
import JSZip from 'jszip'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/execution/remote-sandbox', () => remoteSandboxMock)

import { withCalculatedFormulas } from '@/lib/uploads/documents/xlsx-recalc'

const executeInSandboxMock = remoteSandboxMockFns.mockExecuteInSandbox

/** A workbook whose one sheet holds `cells`, laid out the way the writing library saved them. */
async function workbookWith(cells: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file('xl/workbook.xml', '<workbook/>')
  zip.file(
    'xl/worksheets/sheet1.xml',
    `<worksheet><cols><col min="1" max="2" width="12"/></cols><sheetData><row r="1">${cells}</row></sheetData></worksheet>`
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('withCalculatedFormulas', () => {
  beforeEach(() => {
    setEnvFlags({ isDocSandboxEnabled: true })
  })
  afterAll(resetEnvFlagsMock)

  it.each([
    ['a formula openpyxl saved with an empty value', '<c r="A1"><f>SUM(B1:B2)</f><v></v></c>'],
    ['a formula saved with no value at all', '<c r="A1"><f>B1*2</f></c>'],
    ['a shared formula without a value', '<c r="A1" s="1"/><c r="B1"><f t="shared" si="0"/></c>'],
  ])('recalculates a workbook with %s', async (_name, cells) => {
    const workbook = await workbookWith(cells)
    const recalculated = await workbookWith('<c r="A1"><f>B1*2</f><v>4</v></c>')
    executeInSandboxMock.mockResolvedValue({
      exportedFileContent: recalculated.toString('base64'),
    })

    const result = await withCalculatedFormulas(workbook, 'model.xlsx')

    expect(result.equals(recalculated)).toBe(true)
    expect(executeInSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxKind: 'doc' })
    )
  })

  it.each([
    ['a workbook whose formulas carry results', 'model.xlsx', '<c r="A1"><f>B1</f><v>1</v></c>'],
    [
      'a formula whose result is empty text, after a formatted blank',
      'model.xlsx',
      '<c r="A1" s="2"/><c r="B1" t="str"><f>IF(C1,"","x")</f><v></v></c>',
    ],
    ['values and formatted blanks only', 'model.xlsx', '<c r="A1" s="2"/><c r="B1"><v>7</v></c>'],
    ['a macro workbook', 'model.xlsm', '<c r="A1"><f>B1</f><v></v></c>'],
  ])('leaves %s untouched without a sandbox run', async (_name, fileName, cells) => {
    const workbook = await workbookWith(cells)

    expect(await withCalculatedFormulas(workbook, fileName)).toBe(workbook)
    expect(executeInSandboxMock).not.toHaveBeenCalled()
  })

  it('leaves the workbook untouched where no document sandbox is configured', async () => {
    setEnvFlags({ isDocSandboxEnabled: false })
    const workbook = await workbookWith('<c r="A1"><f>B1*2</f><v></v></c>')

    expect(await withCalculatedFormulas(workbook, 'model.xlsx')).toBe(workbook)
    expect(executeInSandboxMock).not.toHaveBeenCalled()
  })

  it.each([
    ['the sandbox run fails', { error: 'soffice crashed' }],
    [
      'the sandbox returns something other than a workbook',
      { exportedFileContent: 'bm90IGEgemlw' },
    ],
  ])('keeps the original workbook when %s', async (_name, sandboxResult) => {
    const workbook = await workbookWith('<c r="A1"><f>B1*2</f><v></v></c>')
    executeInSandboxMock.mockResolvedValue(sandboxResult)

    expect(await withCalculatedFormulas(workbook, 'model.xlsx')).toBe(workbook)
  })

  it.each([
    [
      'a truncated workbook',
      async () => {
        const whole = await workbookWith('<c r="A1"><f>B1*2</f><v>4</v></c>')
        return whole.subarray(0, whole.length / 2)
      },
    ],
    ['an empty archive', () => new JSZip().generateAsync({ type: 'nodebuffer' })],
  ])('keeps the original workbook when the sandbox returns %s', async (_name, output) => {
    const workbook = await workbookWith('<c r="A1"><f>B1*2</f><v></v></c>')
    executeInSandboxMock.mockResolvedValue({
      exportedFileContent: (await output()).toString('base64'),
    })

    expect(await withCalculatedFormulas(workbook, 'model.xlsx')).toBe(workbook)
  })

  it('keeps a file that is not a workbook at all', async () => {
    const notAWorkbook = Buffer.from('plain text saved as .xlsx')

    expect(await withCalculatedFormulas(notAWorkbook, 'broken.xlsx')).toBe(notAWorkbook)
    expect(executeInSandboxMock).not.toHaveBeenCalled()
  })

  it('stops a cancelled request instead of saving the workbook', async () => {
    const workbook = await workbookWith('<c r="A1"><f>B1*2</f><v></v></c>')
    const controller = new AbortController()
    executeInSandboxMock.mockImplementation(async () => {
      controller.abort(new Error('run stopped'))
      return { exportedFileContent: Buffer.from('PK\x03\x04 late').toString('base64') }
    })

    await expect(withCalculatedFormulas(workbook, 'model.xlsx', controller.signal)).rejects.toThrow(
      'run stopped'
    )
  })
})
