import { describe, expect, it } from 'vitest'
import {
  extractEmbeddedFileRef,
  extractImgSrcs,
  replaceImgSrcs,
  storedFileId,
} from '@/lib/uploads/utils/embedded-image-ref'

const KEY = 'workspace/W1/1700000000000-deadbeefdeadbeef-photo.png'
const ENCODED = encodeURIComponent(KEY)

describe('extractEmbeddedFileRef', () => {
  it('parses serve-url embeds (encoded, raw, and s3/blob prefixed) to the workspace key', () => {
    expect(extractEmbeddedFileRef(`/api/files/serve/${ENCODED}?context=workspace`)).toEqual({
      key: KEY,
    })
    expect(extractEmbeddedFileRef(`/api/files/serve/s3/${ENCODED}`)).toEqual({ key: KEY })
    expect(extractEmbeddedFileRef(`/api/files/serve/blob/${ENCODED}`)).toEqual({ key: KEY })
    expect(extractEmbeddedFileRef(`/api/files/serve/gcs/${ENCODED}`)).toEqual({ key: KEY })
  })

  it('keeps a reference naming the workspace a moved file came from, but never another Project’s', () => {
    const embed = (key: string) => `/api/files/serve/${encodeURIComponent(key)}`
    const workspace = { entityType: 'workspace', entityId: 'W2' } as const
    expect(extractEmbeddedFileRef(embed(KEY), workspace)).toEqual({ key: KEY })
    for (const src of ['/workspace/W1/files/wf_abc', 'sim:file/wf_abc?workspace=W1']) {
      expect(extractEmbeddedFileRef(src, workspace)).toEqual({ fileId: 'wf_abc' })
    }
    const project = { entityType: 'project', entityId: 'P1' } as const
    for (const src of [
      embed('project/P2/photo.png'),
      embed(KEY),
      '/projects/P2/files/wf_abc',
      '/workspace/W1/files/wf_abc',
      'sim:file/wf_abc?project=P2',
      'sim:file/wf_abc?workspace=W1',
    ]) {
      expect(extractEmbeddedFileRef(src, project)).toBeNull()
    }
    expect(extractEmbeddedFileRef('sim:file/wf_abc?project=P1', workspace)).toBeNull()
  })

  it('parses view-url and in-app-path embeds to the file id', () => {
    expect(extractEmbeddedFileRef('/api/files/view/wf_YwDXi8eWOkTxn0sbgChlB')).toEqual({
      fileId: 'wf_YwDXi8eWOkTxn0sbgChlB',
    })
    expect(extractEmbeddedFileRef('/workspace/W1/files/wf_abc')).toEqual({ fileId: 'wf_abc' })
  })

  /**
   * The export bundler rewrites an embed by searching the document for the id it was handed, so a
   * decoded id would bundle the asset and leave the markdown pointing at the API URL.
   */
  it('returns the id as spelled in the src, so the export can find it again', () => {
    expect(extractEmbeddedFileRef('/api/files/view/wf%5Fabc')).toEqual({ fileId: 'wf%5Fabc' })
    expect(extractEmbeddedFileRef('/workspace/W1/files/wf%5Fabc')).toEqual({ fileId: 'wf%5Fabc' })
  })

  it('returns null for external, data, and non-workspace serve urls', () => {
    expect(extractEmbeddedFileRef('https://cdn.example.com/a.png')).toBeNull()
    expect(extractEmbeddedFileRef('data:image/png;base64,AAAA')).toBeNull()
    expect(extractEmbeddedFileRef('/api/files/serve/profile-pictures%2Fu1%2Favatar.png')).toBeNull()
  })
})

describe('storedFileId', () => {
  it('decodes a document-spelled id exactly once', () => {
    expect(storedFileId('wf%5Fabc')).toBe('wf_abc')
    expect(storedFileId('wf%255Fabc')).toBe('wf%5Fabc')
  })

  it('leaves malformed encodings unchanged', () => {
    expect(storedFileId('wf%5')).toBe('wf%5')
  })
})

describe('extractImgSrcs', () => {
  it('reads double-quoted, single-quoted, and unquoted srcs in document order', () => {
    expect(
      extractImgSrcs(
        `<img src="/a.png"><p>text</p><img src='/b.png'><img src=/c.png><img src="/a.png">`
      )
    ).toEqual(['/a.png', '/b.png', '/c.png', '/a.png'])
  })

  it('reads src as an HTML parser does when other attributes resemble it', () => {
    expect(
      extractImgSrcs(
        [
          '<img alt="Q3 > Q2" src="/a.png">',
          '<img src="/b.png" data-src="/x.png">',
          '<img src="/c.png" alt="set src=/y.png">',
          '<img data-src="/z.png">',
          '<image src="/w.png">',
        ].join('')
      )
    ).toEqual(['/a.png', '/b.png', '/c.png'])
  })

  it('stays linear on unterminated tags', () => {
    const hostile = ['<img ', '<img a="', "<img a='", '<img a ', `<img${' '.repeat(50)}`]
    const started = performance.now()
    for (const piece of hostile) extractImgSrcs(piece.repeat(1_000_000 / piece.length))
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})

describe('replaceImgSrcs', () => {
  it('rewrites only the src value, whatever its quoting', () => {
    const html = `<a href="/a"><img alt="/a" src="/a"><img src='/a'><img src=/a><img src="/b">/a`
    expect(replaceImgSrcs(html, (src) => (src === '/a' ? '$&-new' : undefined))).toBe(
      `<a href="/a"><img alt="/a" src="$&-new"><img src='$&-new'><img src=$&-new><img src="/b">/a`
    )
  })
})
