import { describe, expect, it } from 'vitest'
import {
  assertFileContentAllowed,
  assertFileNameAllowed,
} from '@/lib/uploads/server/content-policy'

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

describe('assertFileContentAllowed', () => {
  it('refuses a program renamed to an image or an unknown extension', () => {
    expect(() => assertFileContentAllowed('holiday.png', windowsProgram())).toThrow(
      /Programs and installers/
    )
    expect(() =>
      assertFileContentAllowed('build.bin', Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]))
    ).toThrow(/Programs and installers/)
    expect(() =>
      assertFileContentAllowed('tool', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 7, 0, 0, 1]))
    ).toThrow(/Programs and installers/)
  })

  it('refuses program extensions whatever the bytes', () => {
    expect(() => assertFileContentAllowed('setup.exe', Buffer.from('hello'))).toThrow(/\.exe/)
    expect(() => assertFileNameAllowed('Install.MSI')).toThrow(/\.msi/)
    expect(() => assertFileNameAllowed('run.ps1')).toThrow(/\.ps1/)
  })

  it('refuses bytes that are not the format the extension names', () => {
    expect(() => assertFileContentAllowed('photo.png', JPEG)).toThrow(/valid \.png/)
    expect(() => assertFileContentAllowed('report.pdf', HTML)).toThrow(/valid \.pdf/)
    expect(() => assertFileContentAllowed('slides.pptx', HTML)).toThrow(/valid \.pptx/)
  })

  it('refuses bytes that are not the format the declared type names', () => {
    expect(() => assertFileContentAllowed('avatar', HTML, 'image/png; charset=utf-8')).toThrow(
      /valid image\/png/
    )
  })

  it('accepts files whose bytes match their extension', () => {
    expect(() => assertFileContentAllowed('photo.PNG', PNG, 'image/png')).not.toThrow()
    expect(() => assertFileContentAllowed('photo.jpeg', JPEG)).not.toThrow()
    expect(() => assertFileContentAllowed('notes.docx', ZIP)).not.toThrow()
    expect(() =>
      assertFileContentAllowed('clip.mp4', Buffer.from('\0\0\0\x18ftypmp42', 'latin1'))
    ).not.toThrow()
    expect(() =>
      assertFileContentAllowed(
        'scan.pdf',
        Buffer.concat([Buffer.alloc(200, 0x20), Buffer.from('%PDF-1.7')])
      )
    ).not.toThrow()
  })

  it('stores formats it has no signature for, and text that merely starts with MZ', () => {
    expect(() =>
      assertFileContentAllowed('scene.blend', Buffer.from([0x42, 0x4c, 0x45, 0x4e, 0x44, 0]))
    ).not.toThrow()
    expect(() =>
      assertFileContentAllowed('main.tf', Buffer.from('resource "x" "y" {}'))
    ).not.toThrow()
    expect(() =>
      assertFileContentAllowed(
        'names.txt',
        Buffer.from(`MZ Mazda, Zoe\n${'Ada Lovelace\n'.repeat(20)}`)
      )
    ).not.toThrow()
  })

  it('lets a file be created empty before it is written', () => {
    expect(() =>
      assertFileContentAllowed('draft.pdf', Buffer.alloc(0), 'application/pdf')
    ).not.toThrow()
  })
})
