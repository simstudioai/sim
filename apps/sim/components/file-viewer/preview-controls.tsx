'use client'

import { useMemo } from 'react'
import { Button } from '@sim/emcn/button'
import { Combobox } from '@sim/emcn/combobox'
import { Menu } from '@sim/emcn/menu'
import { ContentsMenu, type FileHeading } from '@/components/file-viewer/contents-menu'
import { FileControls } from '@/components/file-viewer/file-controls'
import { FindButton } from '@/components/file-viewer/file-find'
import { ZOOM_MAX, ZOOM_PRESETS } from '@/components/file-viewer/preview-zoom'

/** What a document is made of, as a label starts with it. */
const PAGE_LABELS = { page: 'Page', slide: 'Slide' } as const

interface PreviewPages {
  current: number
  total: number
  noun: keyof typeof PAGE_LABELS
  onChange: (page: number) => void
}

interface PreviewZoom {
  /**
   * The whole percent shown. 100 is a document as wide as the page, and an image at its own size, or
   * fitted where that overflows.
   */
  percent: number
  /** How far the wheel reaches, where that is past the presets. */
  max?: number
  onChange: (percent: number) => void
  /** Shows the whole of the page in view, where the preview has pages. */
  onFit?: () => void
}

/** The choice of a whole page, among the percents. */
const FIT_PAGE = 'fit'

/** The presets, doubled up to `max`, with a zoom reached by wheel or pinch in its place among them. */
function zoomOptions({ percent, max = ZOOM_MAX, onFit }: PreviewZoom) {
  const percents = [...ZOOM_PRESETS]
  for (let next = ZOOM_MAX * 2; next <= max; next *= 2) percents.push(next)
  if (!percents.includes(percent)) percents.push(percent)
  const options = percents
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: `${value}%` }))
  return onFit ? [{ value: FIT_PAGE, label: 'Fit page' }, ...options] : options
}

/** Steps to the page before and after, around a list of every page that a typed number searches. */
function PageControls({ current, total, noun, onChange }: PreviewPages) {
  const label = PAGE_LABELS[noun]
  const options = useMemo(
    () =>
      Array.from({ length: total }, (_, index) => ({
        value: String(index + 1),
        label: `${label} ${index + 1}`,
      })),
    [total, label]
  )
  return (
    <>
      <Button
        label={`Previous ${noun}`}
        iconLeft='I140'
        disabled={current <= 1}
        onClick={() => onChange(current - 1)}
      />
      <Combobox
        variant='text'
        label={label}
        searchLabel={`Go to ${noun}`}
        options={options}
        value={String(current)}
        selectedLabel={`${current} / ${total}`}
        onValueChange={(value) => value !== null && onChange(Number(value))}
      />
      <Button
        label={`Next ${noun}`}
        iconLeft='I032'
        disabled={current >= total}
        onClick={() => onChange(current + 1)}
      />
    </>
  )
}

interface PreviewControlsProps {
  /** Opens the preview's find. */
  onFind?: () => void
  headings?: readonly FileHeading[]
  pages?: PreviewPages
  zoom: PreviewZoom
}

/**
 * A preview's controls at the start of its host's bar: find, its contents when it has headings, its
 * pages when it has more than one, and its zoom.
 */
export function PreviewControls({ onFind, headings, pages, zoom }: PreviewControlsProps) {
  return (
    <FileControls side='start'>
      {onFind && <FindButton onOpen={onFind} />}
      {headings && headings.length > 0 && <ContentsMenu headings={() => headings} />}
      {pages && pages.total > 1 && <PageControls {...pages} />}
      <Menu
        label='Zoom'
        icon='zoom'
        triggerSize='default'
        options={zoomOptions(zoom)}
        value={String(zoom.percent)}
        onValueChange={(value) => {
          if (value === FIT_PAGE) zoom.onFit?.()
          else zoom.onChange(Number(value))
        }}
      />
    </FileControls>
  )
}
