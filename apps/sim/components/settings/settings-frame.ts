/**
 * The settings page frame. `SettingsHeaderShell` (and `CredentialDetailLayout` for a settings
 * record) wear {@link SETTINGS_COLUMN_CLASS} and {@link SETTINGS_FRAME_ATTRIBUTE}; inside that
 * column, `SettingsSection` and `SettingsList` put their rows in a bordered card. The switch is
 * CSS (`in-data-[settings-frame]`), not React context, so a dialog or menu a settings page portals
 * out of the column renders its sections flat, as does every surface outside settings (side
 * panels, galleries, the people and integrations pages).
 */

/**
 * The settings page column: 700px wide, 32px under the header bar, 24px between the title
 * block, the search and each section.
 */
export const SETTINGS_COLUMN_CLASS =
  'mx-auto flex w-full max-w-175 flex-col gap-6 pt-8 pb-page-block'

/** Spread on the settings column so its sections render as cards. */
export const SETTINGS_FRAME_ATTRIBUTE = { 'data-settings-frame': '' } as const

/**
 * The section around a settings card or list. Flat: the emcn `Section` geometry (muted 14px
 * header 8px above its rows, rows bleeding 8px past the column). In the frame: the title 12px
 * above the card, both on the column's edge.
 */
export const SETTINGS_SECTION_CLASS =
  '@container/section -mx-2 flex min-w-0 flex-col gap-2 in-data-[settings-frame]:mx-0 in-data-[settings-frame]:gap-3'

/** The section's header line: the title, then any quiet actions on its right. */
export const SETTINGS_SECTION_HEADER_CLASS =
  'flex h-5 items-center gap-0.5 pl-2 text-[var(--text-muted)] text-sm in-data-[settings-frame]:h-auto in-data-[settings-frame]:min-h-6 in-data-[settings-frame]:gap-2 in-data-[settings-frame]:pl-0 in-data-[settings-frame]:text-[var(--text-primary)]'

/** The title itself. In the frame: 16px medium body ink, as Paper's settings section. */
export const SETTINGS_SECTION_TITLE_CLASS =
  'm-0 min-w-0 flex-1 truncate font-normal text-inherit in-data-[settings-frame]:font-medium in-data-[settings-frame]:text-md in-data-[settings-frame]:leading-6'

/** The card chrome in the frame: a 1px line, 12px corners and the card fill. */
const CARD =
  'in-data-[settings-frame]:rounded-[12px] in-data-[settings-frame]:border in-data-[settings-frame]:border-[var(--border)] in-data-[settings-frame]:bg-[var(--surface-2)]'

/**
 * The body of a section of settings rows. Flat: 8px in, level with the header text. In the frame:
 * the card, its rows 20px in from the sides, 16px from the top and bottom, 24px apart.
 */
export const SETTINGS_ROWS_BODY_CLASS = `flex min-w-0 flex-col px-2 ${CARD} in-data-[settings-frame]:gap-6 in-data-[settings-frame]:px-5 in-data-[settings-frame]:py-4`

/**
 * The body of a list of `ActivityRow`s, which carry their own 8px. Flat: the rows bleed to the
 * section's edge. In the frame: the card, padded 8px and 12px so row text lands 20px in, level
 * with a settings row's label.
 */
export const SETTINGS_LIST_BODY_CLASS = `flex min-w-0 flex-col ${CARD} in-data-[settings-frame]:px-3 in-data-[settings-frame]:py-2`
