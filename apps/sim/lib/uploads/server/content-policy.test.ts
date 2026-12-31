import { describe, expect, it } from 'vitest'
import { refusedFileContent, refusedFileName } from '@/lib/uploads/server/content-policy'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46])
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 20, 0, 0, 0])
const HTML = Buffer.from('<!doctype html><script>alert(1)</script>')

/** A minimal Windows PE header: `MZ`, then `PE\0\0` where the offset at 0x3c points. */
function windowsProgram(): Buffer {
  const bytes = Buffer.alloc(0x100)
  bytes.write('MZ', 0, 'latin1')
  bytes.writeUInt32LE(0x80, 0x3c)
  bytes.write('PE\0\0', 0x80, 'latin1')
  return bytes
}

describe('refusedFileContent', () => {
  it('refuses a program renamed to an image or an unknown extension', () => {
    expect(refusedFileContent('holiday.png', windowsProgram())).toMatch(/Programs and installers/)
    expect(refusedFileContent('build.bin', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]))).toMatch(
      /Programs and installers/
    )
    expect(refusedFileContent('tool', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]))).toMatch(
      /Programs and installers/
    )
  })

  it('refuses program extensions whatever the bytes', () => {
    expect(refusedFileContent('setup.exe', Buffer.from('hello'))).toMatch(/\.exe/)
    expect(refusedFileName('Install.MSI')).toMatch(/\.msi/)
    expect(refusedFileName('run.ps1')).toMatch(/\.ps1/)
    expect(refusedFileName('notes-acme.com')).toBeNull()
  })

  it('refuses bytes that are not the format the extension names', () => {
    expect(refusedFileContent('photo.png', HTML)).toMatch(/valid \.png/)
    expect(refusedFileContent('report.pdf', HTML)).toMatch(/valid \.pdf/)
    expect(refusedFileContent('slides.pptx', HTML)).toMatch(/valid \.pptx/)
    // Markup is never generated document source, however it opens.
    const fragment = Buffer.from('<body><script>alert(1)</script></body>')
    expect(refusedFileContent('report.docx', fragment)).toMatch(/valid \.docx/)
    expect(refusedFileContent('report.pdf', fragment)).toMatch(/valid \.pdf/)
    const pageMentioningPdf = Buffer.from('<html><p>%PDF-1.7</p></html>')
    expect(refusedFileContent('report.pdf', pageMentioningPdf)).toMatch(/valid \.pdf/)
    expect(refusedFileContent('clip.mp4', Buffer.from([0, 0, 0, 0, 1, 2, 3, 4]))).toMatch(
      /valid \.mp4/
    )
  })

  it('accepts the real-world variants of a format', () => {
    // An image saved under another image format's extension still displays.
    expect(refusedFileContent('photo.jpg', PNG, 'image/jpeg')).toBeNull()
    // A password-protected or legacy Office file is an OLE container, not a ZIP.
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
    expect(refusedFileContent('budget.xlsx', ole)).toBeNull()
    // Generated documents are stored as the source text they compile from.
    const source = Buffer.from('const pptx = new PptxGenJS()\npptx.addSlide()\n')
    expect(refusedFileContent('deck.pptx', source, 'text/x-pptxgenjs')).toBeNull()
    expect(refusedFileContent('report.pdf', source, 'application/pdf')).toBeNull()
    expect(refusedFileContent('take.wav', Buffer.from('RF64\0\0\0\0WAVEds64', 'latin1'))).toBeNull()
    const taggedFlac = Buffer.from('ID3\x04\0\0\0\0\0\x02..fLaC', 'latin1')
    expect(refusedFileContent('song.flac', taggedFlac)).toBeNull()
    const taggedMp3 = Buffer.from('ID3\x04\0\0\0\0\0\x02..\xff\xfb\x90\x64', 'latin1')
    expect(refusedFileContent('song.flac', taggedMp3)).toMatch(/valid \.flac/)
    expect(refusedFileContent('clip.mp4', Buffer.from('\0\0\0\x08freeftyp', 'latin1'))).toBeNull()
  })

  it('refuses bytes that are not the format the declared type names', () => {
    expect(refusedFileContent('upload', HTML, 'application/x-pdf')).toMatch(
      /valid application\/x-pdf/
    )
    expect(refusedFileContent('avatar', HTML, 'image/png; charset=utf-8')).toMatch(
      /valid image\/png/
    )
  })

  it('accepts files whose bytes match their extension', () => {
    expect(refusedFileContent('photo.PNG', PNG, 'image/png')).toBeNull()
    expect(refusedFileContent('photo.jpeg', JPEG)).toBeNull()
    expect(refusedFileContent('notes.docx', ZIP)).toBeNull()
    expect(refusedFileContent('clip.mp4', Buffer.from('\0\0\0\x18ftypmp42', 'latin1'))).toBeNull()
    const pdfAfterBlankLines = Buffer.concat([Buffer.alloc(200, 0x20), Buffer.from('%PDF-1.7')])
    expect(refusedFileContent('scan.pdf', pdfAfterBlankLines)).toBeNull()
  })

  it('stores formats it has no signature for, and text that merely starts with MZ', () => {
    expect(
      refusedFileContent('scene.blend', Buffer.from([0x42, 0x4c, 0x45, 0x4e, 0x44, 0]))
    ).toBeNull()
    expect(refusedFileContent('main.tf', Buffer.from('resource "x" "y" {}'))).toBeNull()
    const names = Buffer.from(`MZ Mazda, Zoe\n${'Ada Lovelace\n'.repeat(20)}`)
    expect(refusedFileContent('names.txt', names)).toBeNull()
  })

  it('refuses universal Mach-O programs in either byte order, and PE headers past the bytes read', () => {
    for (const magic of [0xcafebabf, 0xbebafeca, 0xbfbafeca]) {
      const head = Buffer.alloc(8)
      head.writeUInt32BE(magic, 0)
      expect(refusedFileContent('tool', head)).toMatch(/Programs and installers/)
    }
    const farPe = Buffer.alloc(0x100)
    farPe.write('MZ', 0, 'latin1')
    farPe.writeUInt32LE(0x10000, 0x3c)
    expect(refusedFileContent('setup.bin', farPe)).toMatch(/Programs and installers/)
  })

  it('checks the other raster formats, and FLAC behind an ID3 tag with a footer', () => {
    expect(refusedFileContent('scan.tiff', Buffer.from('II*\0\x08\0\0\0', 'latin1'))).toBeNull()
    expect(refusedFileContent('big.tif', Buffer.from('MM\0+\0\x08\0\0', 'latin1'))).toBeNull()
    expect(refusedFileContent('scan.bmp', HTML)).toMatch(/valid \.bmp/)
    expect(refusedFileContent('photo.heic', Buffer.from('\0\0\0\x18ftypheic', 'latin1'))).toBeNull()
    expect(refusedFileContent('favicon.ico', Buffer.from('\0\0\x01\0\x01\0', 'latin1'))).toBeNull()
    const footed = Buffer.from('ID3\x04\0\x10\0\0\0\x02..0123456789fLaC', 'latin1')
    expect(refusedFileContent('song.flac', footed)).toBeNull()
  })

  it('checks AVI video, and leaves names that look like object internals alone', () => {
    expect(refusedFileContent('clip.avi', Buffer.from('RIFF\0\0\0\0AVI LIST', 'latin1'))).toBeNull()
    expect(refusedFileContent('clip.avi', HTML)).toMatch(/valid \.avi/)
    expect(refusedFileContent('notes.__proto__', HTML)).toBeNull()
    expect(refusedFileContent('notes.constructor', HTML)).toBeNull()
  })

  it('lets a file be created empty before it is written', () => {
    expect(refusedFileContent('draft.pdf', Buffer.alloc(0), 'application/pdf')).toBeNull()
  })
})
