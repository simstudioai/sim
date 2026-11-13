import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'
import { PeopleSentence } from '@/app/(product)/o/[organizationId]/connect/_components/people-sentence/people-sentence'

interface IntegrationUsageProps {
  people: readonly IntegrationPerson[]
  total?: number
}

export function IntegrationUsageText({ people, total }: IntegrationUsageProps) {
  if (people.length < 2) return null
  return <PeopleSentence prefix='Used by' people={people} total={total} />
}
