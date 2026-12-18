import type { Locator } from '@playwright/test'

/**
 * The "…" button of the row that holds `row`, such as a sidebar chat or workspace link. Every row's
 * button carries the same generic name, so it is found from its row: the nearest element around
 * `row` that holds a button of that name.
 */
export function rowActions(row: Locator, name = 'Actions') {
  return row
    .locator(`xpath=ancestor::*[.//button[@aria-label="${name}"]][1]`)
    .getByRole('button', { name, exact: true })
}
