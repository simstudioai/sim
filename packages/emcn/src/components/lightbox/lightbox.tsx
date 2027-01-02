'use client'

import { type ReactElement, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Minus, Plus } from '../../icons'
import { cn } from '../../lib/cn'
import { bindPreviewWheelZoom } from '../../lib/preview-wheel-zoom'
import { Chip } from '../chip/chip'
import { chipFieldSurfaceClass } from '../chip/chrome'
import { Modal, ModalClose, ModalContent, ModalTrigger } from '../modal/modal'

export interface LightboxProps {
  /** A button that opens the viewer. */
  children: ReactElement
  src: string
  alt: string
}

const ZOOM_MIN = 0.25
const ZOOM_MAX = 4
const ZOOM_STEP = 0.25
const ZOOM_WHEEL_SENSITIVITY = 0.005
const MEDIA_CLASS = 'block size-auto max-h-[calc(100dvh-6rem)] max-w-[92vw] object-contain'

interface ZoomAnchor {
  clientX: number
  clientY: number
  fractionX: number
  fractionY: number
}

function centerViewport(viewport: HTMLDivElement | null) {
  if (!viewport) return
  viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2
  viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2
}

/**
 * A click-to-close image viewer with bottom zoom controls, the platform's modal
 * focus trap, Escape dismissal, and focus restoration to its trigger.
 *
 * @example
 * ```tsx
 * <Lightbox src={src} alt='Screenshot'>
 *   <button type='button'><img src={src} alt='Screenshot' /></button>
 * </Lightbox>
 * ```
 */
export function Lightbox({ children, src, alt }: LightboxProps) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const mediaFrameRef = useRef<HTMLButtonElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null)
  const [open, setOpen] = useState(false)
  const [zoom, setZoom] = useState(1)

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen) {
      zoomAnchorRef.current = null
      setZoom(1)
    }
    setOpen(nextOpen)
  }

  function handleControlZoom(nextZoom: number) {
    zoomAnchorRef.current = null
    setZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nextZoom)))
  }

  const attachViewport = useCallback((viewport: HTMLDivElement | null) => {
    viewportRef.current = viewport
    if (!viewport) return

    const unbind = bindPreviewWheelZoom(viewport, (event) => {
      const frame = mediaFrameRef.current?.getBoundingClientRect()
      if (frame && frame.width > 0 && frame.height > 0) {
        zoomAnchorRef.current = {
          clientX: event.clientX,
          clientY: event.clientY,
          fractionX: (event.clientX - frame.left) / frame.width,
          fractionY: (event.clientY - frame.top) / frame.height,
        }
      }
      setZoom((current) =>
        Math.min(
          ZOOM_MAX,
          Math.max(ZOOM_MIN, current * Math.exp(-event.deltaY * ZOOM_WHEEL_SENSITIVITY))
        )
      )
    })

    return () => {
      unbind()
      viewportRef.current = null
    }
  }, [])

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    const anchor = zoomAnchorRef.current
    const frame = mediaFrameRef.current?.getBoundingClientRect()
    if (viewport && anchor && frame) {
      viewport.scrollLeft += frame.left + anchor.fractionX * frame.width - anchor.clientX
      viewport.scrollTop += frame.top + anchor.fractionY * frame.height - anchor.clientY
    } else {
      centerViewport(viewport)
    }
    zoomAnchorRef.current = null
  }, [open, zoom])

  return (
    <Modal open={open} onOpenChange={handleOpenChange}>
      <ModalTrigger asChild>{children}</ModalTrigger>
      <ModalContent
        size='full'
        srTitle={alt || 'Media viewer'}
        overlayClassName='bg-[var(--scrim-media)]'
        className='h-dvh max-h-none w-screen max-w-none min-w-full gap-3 py-4 outline-none'
        onClick={(event) => {
          const { target } = event
          if (!(target instanceof Node && controlsRef.current?.contains(target))) setOpen(false)
        }}
      >
        <div ref={attachViewport} className='min-h-0 flex-1 overflow-auto overscroll-contain'>
          <div className='flex min-h-full w-max min-w-full items-center justify-center'>
            <ModalClose asChild>
              <button
                ref={mediaFrameRef}
                type='button'
                aria-label='Close media viewer'
                className='m-1 block shrink-0 cursor-pointer overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0 shadow-overlay outline-none'
              >
                <img
                  src={src}
                  alt={alt}
                  draggable={false}
                  onLoad={() => centerViewport(viewportRef.current)}
                  className={MEDIA_CLASS}
                  style={{ zoom }}
                />
              </button>
            </ModalClose>
          </div>
        </div>
        <div
          ref={controlsRef}
          role='group'
          aria-label='Media zoom'
          className={cn(
            chipFieldSurfaceClass,
            'mx-auto flex max-w-[92vw] shrink-0 flex-wrap items-center justify-center p-1 shadow-overlay'
          )}
        >
          <Chip
            leftIcon={Minus}
            aria-label='Zoom out'
            disabled={zoom <= ZOOM_MIN}
            disabledReason='Already at minimum zoom'
            onClick={() => handleControlZoom(zoom - ZOOM_STEP)}
          />
          <Chip
            aria-label={`Reset zoom (${Math.round(zoom * 100)}%)`}
            onClick={() => handleControlZoom(1)}
            className='min-w-16 text-center tabular-nums'
          >
            {Math.round(zoom * 100)}%
          </Chip>
          <Chip
            leftIcon={Plus}
            aria-label='Zoom in'
            disabled={zoom >= ZOOM_MAX}
            disabledReason='Already at maximum zoom'
            onClick={() => handleControlZoom(zoom + ZOOM_STEP)}
          />
        </div>
      </ModalContent>
    </Modal>
  )
}
