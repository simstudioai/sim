import type { Scenario } from '@/app/(product)/_fixtures'
import { createGeneralFixture } from '@/app/(product)/_fixtures/settings/general'
import { createGraphsFixture } from '@/app/(product)/_fixtures/settings/knowledge-graphs'
import type { PreviewPlan } from '@/app/(product)/_lib/navigation'

export interface SettingsFixtureProfile {
  id: string
  name: string
  email: string
  image: string | null
}

export interface SettingsFixtureState {
  scenario: Scenario
  plan: PreviewPlan
  organizationId: string
  referenceTime: number
  general: ReturnType<typeof createGeneralFixture>
  knowledgeGraphs: ReturnType<typeof createGraphsFixture>
  records: Map<string, unknown>
}

/** Only retained in the document that mounted the fixture-enabled Settings route. */
export function createSettingsFixture(
  scenario: Scenario,
  plan: PreviewPlan,
  organizationId: string,
  profile: SettingsFixtureProfile,
  referenceTime: number
): SettingsFixtureState {
  return {
    scenario,
    plan,
    organizationId,
    referenceTime,
    general: createGeneralFixture(profile),
    knowledgeGraphs: createGraphsFixture(scenario),
    records: new Map(),
  }
}
