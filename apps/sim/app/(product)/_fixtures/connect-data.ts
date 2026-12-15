import 'server-only'
import ninaPhoto from '@/app/(product)/_fixtures/media/attendee-1.jpg'
import alexPhoto from '@/app/(product)/_fixtures/media/attendee-2.jpg'
import mayaPhoto from '@/app/(product)/_fixtures/media/attendee-3.jpg'
import type { IntegrationPerson } from '@/app/(product)/_lib/integrations/connect-model'

const emir: IntegrationPerson = { id: 'emir', name: 'Emir Karabeg', email: 'emir@example.test' }
const nina: IntegrationPerson = {
  id: 'nina',
  name: 'Nina Patel',
  email: 'nina@example.test',
  src: ninaPhoto.src,
}
const alex: IntegrationPerson = {
  id: 'alex',
  name: 'Alex Chen',
  email: 'alex@example.test',
  src: alexPhoto.src,
}
const maya: IntegrationPerson = {
  id: 'maya',
  name: 'Maya Thompson',
  email: 'maya@example.test',
  src: mayaPhoto.src,
}
const daniel: IntegrationPerson = { id: 'daniel', name: 'Daniel Kim', email: 'daniel@example.test' }
const people = [emir, nina, alex, maya, daniel]

/** The people Connect's example credentials are shared with, and the one viewing them. */
export interface ConnectPeople {
  viewer: IntegrationPerson
  people: readonly IntegrationPerson[]
}

export function connectPeople(): ConnectPeople {
  return { viewer: emir, people }
}
