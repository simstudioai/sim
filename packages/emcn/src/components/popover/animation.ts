/**
 * Radix open/close animation classes for popover-style surfaces: fade + zoom +
 * directional slide on the platform's strong `ease-out`, with a shorter exit so a
 * dismissed surface gets out of the way, and a `motion-reduce` opt-out. Shared by
 * `DropdownMenuContent`, `ChipDatePicker`, and consumers that build their own
 * popover content. `PopoverContent` does not use them: it opens instantly. Apply
 * alongside a surface's own layout/background classes; a surface built on a bare
 * Radix primitive also sets that primitive's transform origin so it grows from
 * its trigger, as `DropdownMenuContent` does.
 *
 * `animation-duration-*` times only the keyframes (`duration-*` would also set a
 * transition duration on the surface).
 */
export const POPOVER_ANIMATION_CLASSES =
  'ease-out data-[state=closed]:animation-duration-100 data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=open]:animate-in motion-reduce:animate-none'
