'use client'

import { memo } from 'react'
import {
  AudioIcon,
  CsvIcon,
  DocxIcon,
  ImageUp,
  JsonIcon,
  MarkdownIcon,
  PdfIcon,
  TxtIcon,
  VideoIcon,
  XlsxIcon,
} from '@sim/emcn/icons'

const DROP_OVERLAY_ICONS = [
  PdfIcon,
  DocxIcon,
  XlsxIcon,
  CsvIcon,
  TxtIcon,
  MarkdownIcon,
  JsonIcon,
  AudioIcon,
  VideoIcon,
] as const

interface DropOverlayProps {
  imagesOnly?: boolean
}

export const DropOverlay = memo(function DropOverlay({ imagesOnly = false }: DropOverlayProps) {
  return (
    <div className='pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-composer border border-dashed border-[var(--border)] bg-[var(--surface-popup)]'>
      <div className='flex flex-col items-center gap-2'>
        <span className='text-sm text-[var(--text-muted)]'>
          {imagesOnly ? 'Drop images' : 'Drop files'}
        </span>
        <div className='flex items-center gap-2 text-[var(--text-icon)]'>
          {(imagesOnly ? [ImageUp] : DROP_OVERLAY_ICONS).map((Icon, i) => (
            <Icon key={i} className='size-4' />
          ))}
        </div>
      </div>
    </div>
  )
})
