export * from './components'
/**
 * `Calendar` exists in BOTH `./components` (the date picker) and `./icons` (a
 * glyph). Like `Table` above, this explicit re-export resolves the barrel to
 * the COMPONENT; the icon stays available from `@sim/emcn/icons`.
 */
export { Calendar } from './components/calendar/calendar'
export * from './components/charts'
/**
 * `Code` exists in BOTH `./components` (the code editor) and `./icons` (a
 * glyph). Same resolution as `Calendar` and `Table`: the barrel yields the
 * COMPONENT, and the icon stays available from `@sim/emcn/icons`.
 */
export {
  CODE_LINE_HEIGHT_PX,
  Code,
  calculateGutterWidth,
  getCodeEditorProps,
} from './components/code/code'
export {
  scrollFadeAttributes,
  scrollFadeClass,
  scrollFadeXClass,
} from './components/scroll-fade/scroll-fade'
/**
 * `Table` exists in BOTH `./components` (data-table element) and `./icons`
 * (glyph). This explicit re-export resolves the ambiguity to the COMPONENT —
 * always import the icon from `@sim/emcn/icons`. Rendering the
 * component as an icon paints an empty `w-full` table that squeezes its
 * siblings.
 */
export {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/table/table'
export {
  type ClipboardContent,
  useCopyToClipboard,
  writeTextToClipboard,
} from './hooks/use-copy-to-clipboard'
export { isOverlayOpen, useOverlayPresence } from './hooks/use-overlay-presence'
export { usePrefersReducedMotion } from './hooks/use-prefers-reduced-motion'
export { useScrollEdges } from './hooks/use-scroll-edges'
export * from './icons'
export { cn } from './lib/cn'
export { bindHorizontalWheelScroll } from './lib/horizontal-wheel'
export { handleKeyboardActivation, isImeKeyEvent } from './lib/keyboard'
export { EASE_OUT, prefersReducedMotion, smoothScrollBehavior } from './lib/motion'
export { bindPreviewHorizontalWheel, bindPreviewWheelZoom } from './lib/preview-wheel-zoom'
export { assignRef } from './lib/ref'
export { selectionSummary } from './lib/selection-summary'
