import { describe, expect, it } from 'vitest'
import { CsvParser } from '@/lib/file-parsers/csv-parser'

describe('CsvParser preview', () => {
  it('keeps duplicate and numeric headings in source order', async () => {
    const input = Buffer.from('name,2025,2024,name\nA,10,20,B\n')
    const result = await new CsvParser().parseBuffer(input)

    expect(result.content).toBe('name, 2025, 2024, name\nA, 10, 20, B\n')
    expect(result.metadata?.headers).toEqual(['name', '2025', '2024', 'name'])
    expect(result.metadata?.sampledData).toEqual([{ name: 'B', '2025': '10', '2024': '20' }])
  })

  it('reads all headers even when the first data row is short', async () => {
    const input = Buffer.from('name,city,count\nAda\nGrace,London,2\n')
    const result = await new CsvParser().parseBuffer(input)

    expect(result.content).toBe('name, city, count\nAda\nGrace, London, 2\n')
    expect(result.metadata).toMatchObject({
      rowCount: 2,
      headers: ['name', 'city', 'count'],
      sampledData: [{ name: 'Ada' }, { name: 'Grace', city: 'London', count: '2' }],
    })
  })

  it('preserves a header without counting it as a data row', async () => {
    const result = await new CsvParser().parseBuffer(Buffer.from('"Last, First",city\n'))

    expect(result.content).toBe('Last, First, city\n')
    expect(result.metadata).toMatchObject({ rowCount: 0, sampledData: [] })
  })
})
