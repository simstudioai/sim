import { describe, expect, it } from 'vitest'
import { getEmbedInfo } from './media-embed'

describe('getEmbedInfo', () => {
  it('only embeds when the parsed host belongs to the provider', () => {
    expect(getEmbedInfo('https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(getEmbedInfo('https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ')).toBeNull()
    expect(getEmbedInfo('https://evil.com/open.spotify.com/track/abc123')).toBeNull()
    expect(getEmbedInfo('https://vimeo.com.evil.com/123456')).toBeNull()
    expect(getEmbedInfo('https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toEqual({
      url: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
      type: 'iframe',
    })
  })

  it('keeps time fragments and signed queries on direct media links', () => {
    const video = 'https://cdn.example.com/clip.MP4#t=10,20'
    const audio = 'music.mp3?signature=abc#t=15'
    expect(getEmbedInfo(video)).toEqual({ url: video, type: 'video' })
    expect(getEmbedInfo(audio)).toEqual({ url: audio, type: 'audio' })
  })

  it('ignores media extensions found only in a query or fragment', () => {
    expect(getEmbedInfo('https://example.com/watch?file=clip.mp4')).toBeNull()
    expect(getEmbedInfo('https://example.com/list#music.mp3')).toBeNull()
  })

  describe('Dropbox', () => {
    it('does not apply the Dropbox direct-link rewrite to look-alike hosts', () => {
      expect(getEmbedInfo('https://dropbox.com.evil.com/clip.mp4')?.url).not.toContain(
        'dropboxusercontent.com'
      )
      expect(getEmbedInfo('https://evil.com/?x=dropbox.com/clip.mp4')?.url).not.toContain(
        'dropboxusercontent.com'
      )
    })
  })
})
