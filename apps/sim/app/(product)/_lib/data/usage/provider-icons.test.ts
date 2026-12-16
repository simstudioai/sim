/**
 * @vitest-environment node
 *
 * A gap is silent: a usage row for a model provider the map leaves out renders the generic mark
 * where its neighbours show their brand.
 */
import { expect, it } from 'vitest'
import { MODEL_PROVIDER_ICONS } from '@/app/(product)/_lib/data/usage/provider-icons'
import { SIM_AUTO_MODEL_ID } from '@/providers/model-lookup'
import { PROVIDER_DEFINITIONS } from '@/providers/models'

it('has a mark for every provider the model registry defines, and for Auto', () => {
  const missing = [...Object.keys(PROVIDER_DEFINITIONS), SIM_AUTO_MODEL_ID].filter(
    (id) => !MODEL_PROVIDER_ICONS[id]
  )
  expect(missing).toEqual([])
})
