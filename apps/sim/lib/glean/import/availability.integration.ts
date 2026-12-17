/** Which organizations' members find importing from Glean in their settings, over real PostgreSQL. */
import { describe, expect, it } from 'vitest'
import { isGleanImportSetUp } from '@/lib/glean/import/availability'
import { addPerson, withGleanFixtures } from '@/lib/glean/import/fixtures.test-helpers'
import { saveSettings } from '@/lib/glean/import/settings'

withGleanFixtures({ root: '' })

describe('which organizations have importing from Glean in their settings', () => {
  it('has it from when an admin first sets it up, and still once it is turned off', async () => {
    const { organizationId, userId } = await addPerson({ settings: false })
    await addPerson()
    expect(await isGleanImportSetUp(organizationId)).toBe(false)

    await saveSettings(organizationId, userId, { enabled: true })
    expect(await isGleanImportSetUp(organizationId)).toBe(true)

    await saveSettings(organizationId, userId, { enabled: false })
    expect(await isGleanImportSetUp(organizationId)).toBe(true)
  })
})
