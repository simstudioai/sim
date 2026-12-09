import { describe, expect, it } from 'vitest'
import { parseS3Uri } from '@/lib/internal/textract/document-input'

describe('parseS3Uri', () => {
  it('rejects path traversal in the key', () => {
    expect(() => parseS3Uri('s3://my-bucket/../secrets.pdf')).toThrow('path traversal')
  })
})
