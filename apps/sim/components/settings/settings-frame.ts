/**
 * The settings page frame. `SettingsHeaderShell` wears {@link SETTINGS_COLUMN_CLASS} and
 * {@link SETTINGS_FRAME_ATTRIBUTE}; inside that column, `SettingsSection` and `SettingsList` put their rows in a bordered card. The switch is
 * CSS (`in-data-[settings-frame]`), not React context, so a dialog or menu a settings page portals
 * out of the column renders its sections flat, as does every surface outside settings (side
 * panels, galleries, the people and integrations pages).
 */

/**
 * The settings page column: 700px wide, 32px under the header bar, 24px between the title
 * block, the search and each section. Its controls are the 32px settings controls.
 */
export const SETTINGS_COLUMN_CLASS =
  'mx-auto flex w-full max-w-175 flex-col gap-6 pt-8 pb-page-block [--chip-height:2rem]'

/** Spread on the settings column so its sections render as cards. */
export const SETTINGS_FRAME_ATTRIBUTE = { 'data-settings-frame': '' } as const

/**
 * The section around a settings card or list. Flat: the emcn `Section` geometry (14px medium
 * header 8px above its rows, rows bleeding 8px past the column). In the frame: the title 12px
 * above the card, and the card's text on the title's line.
 */
export const SETTINGS_SECTION_CLASS =
  '@container/section -mx-2 flex min-w-0 flex-col gap-2 in-data-[settings-frame]:mx-0 in-data-[settings-frame]:gap-3'

/**
 * The section's header line: the title, then any quiet actions on its right. In the frame it is
 * a fixed 24px line and a 32px action overhangs it, so every title stands 12px above its card.
 * From `md` the card is pulled out by its 21px (1px line, 20px inset) into the page gutter, so its
 * text sits on the column's edge with the title; a phone's 16px gutter has no room for that, so
 * there the header is inset 21px on both sides instead.
 *
 * Either way the header's inner edges are the rows' text lines: flat, 8px inside the section's
 * 8px bleed (the column's edges); in the frame from `md`, the column's edges, where the pulled
 * card's text sits; below `md`, 21px in, on the unpulled card's text. So an action's shape ends on
 * the rows' end line, and a bare chip (the last action) takes `edge='end'` to put its label there
 * with its hover pill reaching past; a bordered chip, a dropdown, a field or a badge keeps its box
 * on the line.
 */
export const SETTINGS_SECTION_HEADER_CLASS =
  'flex h-5 items-center gap-0.5 px-2 text-[var(--text-primary)] text-sm in-data-[settings-frame]:h-6 in-data-[settings-frame]:gap-2 in-data-[settings-frame]:px-0 max-md:in-data-[settings-frame]:px-5.25'

/** The header's action cluster. */
export const SETTINGS_SECTION_ACTIONS_CLASS =
  'flex items-center gap-2 in-data-[settings-frame]:-my-1'

/**
 * The title itself: the section label, 14px medium body ink, the one label every flat section
 * wears (the emcn `Section` page header too). In the frame: 16px.
 */
export const SETTINGS_SECTION_TITLE_CLASS =
  'm-0 min-w-0 flex-1 truncate font-medium text-inherit in-data-[settings-frame]:text-md in-data-[settings-frame]:leading-6'

/**
 * The card chrome in the frame: a 1px line, 12px corners and the card fill, pulled out from `md` by
 * its line and inset so its text sits on the column's edge.
 */
const CARD =
  'in-data-[settings-frame]:md:-mx-5.25 in-data-[settings-frame]:rounded-card in-data-[settings-frame]:border in-data-[settings-frame]:border-[var(--border)] in-data-[settings-frame]:bg-[var(--surface-2)]'

/**
 * The body of a section of settings rows. Flat: 8px in, level with the header text, rows 20px
 * apart (the field rhythm of every details page and dialog). In the frame:
 * the card, its rows 20px in from the sides, 16px from the top and bottom, 24px apart. A card
 * holding an `ActivityLog`, whose rows carry their own 8px, pads 8px vertically like a list.
 */
export const SETTINGS_ROWS_BODY_CLASS = `flex min-w-0 flex-col gap-5 px-2 ${CARD} in-data-[settings-frame]:gap-6 in-data-[settings-frame]:px-5 in-data-[settings-frame]:py-4 in-data-[settings-frame]:has-[[data-activity-log]]:py-2`

/**
 * The body of a list of `ActivityRow`s, which carry their own 8px. Flat: the rows bleed to the
 * section's edge. In the frame: the card, padded 8px and 12px so row text lands 20px in, level
 * with a settings row's label.
 */
export const SETTINGS_LIST_BODY_CLASS = `flex min-w-0 flex-col ${CARD} in-data-[settings-frame]:px-3 in-data-[settings-frame]:py-2`
