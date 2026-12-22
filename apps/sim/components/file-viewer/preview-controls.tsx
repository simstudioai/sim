'use client'

import { Button } from '@sim/emcn/button'
import { Menu } from '@sim/emcn/menu'
import { FileControls } from '@/components/file-viewer/file-controls'
import styles from '@/components/file-viewer/preview-controls.module.css'
import { ZOOM_MAX, ZOOM_PRESETS } from '@/components/file-viewer/preview-zoom'

interface PreviewPages {
  current: number
  total: number
  /** What one step moves by, such as "page" or "slide". */
  noun: string
  onChange: (page: number) => void
}

interface PreviewZoom {
  /** The whole percent shown; 100 is the file at its own size, or fitted where that overflows. */
  percent: number
  /** How far the wheel reaches, where that is past the presets. */
  max?: number
  onChange: (percent: number) => void
}

/** The presets, doubled up to `max`, with a zoom reached by wheel or pinch in its place among them. */
function zoomOptions({ percent, max = ZOOM_MAX }: PreviewZoom) {
  const percents = [...ZOOM_PRESETS]
  for (let next = ZOOM_MAX * 2; next <= max; next *= 2) percents.push(next)
  if (!percents.includes(percent)) percents.push(percent)
  return percents
    .sort((a, b) => a - b)
    .map((value) => ({ value: String(value), label: `${value}%` }))
}

/** A preview's page steps, when it has more than one, and its zoom, at the start of its host's bar. */
export function PreviewControls({ pages, zoom }: { pages?: PreviewPages; zoom?: PreviewZoom }) {
  return (
    <FileControls side='start'>
      {pages && pages.total > 1 && (
        <>
          <Button
            label={`Previous ${pages.noun}`}
            iconLeft='I140'
            disabled={pages.current <= 1}
            onClick={() => pages.onChange(pages.current - 1)}
          />
          <span className={styles.count}>
            {pages.current} / {pages.total}
          </span>
          <Button
            label={`Next ${pages.noun}`}
            iconLeft='I032'
            disabled={pages.current >= pages.total}
            onClick={() => pages.onChange(pages.current + 1)}
          />
        </>
      )}
      {zoom && (
        <Menu
          label='Zoom'
          triggerSize='default'
          options={zoomOptions(zoom)}
          value={String(zoom.percent)}
          onValueChange={(value) => zoom.onChange(Number(value))}
        />
      )}
    </FileControls>
  )
}
