import { Button } from '@sim/emcn/button'
import styles from '@/components/file-viewer/preview-toolbar.module.css'

interface PreviewNavigation {
  current: number
  total: number
  /** What one step moves by, such as "page" or "slide". */
  label: string
  onPrevious: () => void
  onNext: () => void
}

interface PreviewZoom {
  label: string
  onZoomOut: () => void
  onZoomIn: () => void
  canZoomOut?: boolean
  canZoomIn?: boolean
  onReset?: () => void
}

interface PreviewToolbarProps {
  navigation?: PreviewNavigation
  zoom?: PreviewZoom
}

/** Page or slide steps at the start and zoom at the end, above a document preview. */
export function PreviewToolbar({ navigation, zoom }: PreviewToolbarProps) {
  return (
    <div className={styles.toolbar}>
      <div className={styles.group}>
        {navigation && (
          <>
            <Button
              label={`Previous ${navigation.label}`}
              iconLeft='I140'
              size='sm'
              disabled={navigation.current <= 1}
              onClick={navigation.onPrevious}
            />
            <span className={styles.count} data-type='T060'>
              {navigation.total > 0 ? `${navigation.current} / ${navigation.total}` : '0 / 0'}
            </span>
            <Button
              label={`Next ${navigation.label}`}
              iconLeft='I032'
              size='sm'
              disabled={navigation.current >= navigation.total}
              onClick={navigation.onNext}
            />
          </>
        )}
      </div>
      {zoom && (
        <div className={styles.group}>
          {zoom.onReset && (
            <Button size='sm' onClick={zoom.onReset}>
              Reset
            </Button>
          )}
          <Button
            label='Zoom out'
            iconLeft='I134'
            size='sm'
            disabled={zoom.canZoomOut === false}
            onClick={zoom.onZoomOut}
          />
          <span className={styles.count} data-type='T060' aria-live='polite'>
            {zoom.label}
          </span>
          <Button
            label='Zoom in'
            iconLeft='I074'
            size='sm'
            disabled={zoom.canZoomIn === false}
            onClick={zoom.onZoomIn}
          />
        </div>
      )}
    </div>
  )
}
