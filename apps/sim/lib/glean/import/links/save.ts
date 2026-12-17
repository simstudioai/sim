import { AuditAction, recordAuditOnce } from '@sim/audit'
import type { SourceImportObjectRef } from '@sim/db/schema'
import { generateShortId } from '@sim/utils/id'
import type { DbTransaction } from '@/lib/db/types'
import { leadsToTheSame, revisionOf, toSimLinkFields } from '@/lib/glean/import/links/fields'
import type { GleanPriorWrite, GleanWriteResult } from '@/lib/glean/import/writer'
import type { GleanGoLinkItem } from '@/lib/glean/types'
import { savedSimLinkMetadata, simLinkAudit } from '@/lib/sim-links/audit'
import {
  findSimLinkDestination,
  insertSimLinkIfFree,
  lockSimLink,
  updateSimLinkIfFree,
} from '@/lib/sim-links/repository'
import type { SimLinkFields } from '@/lib/sim-links/validation'

/** Times a name may be taken and then free again, each while this is being decided. */
const MAX_NAME_TRIES = 3

interface GoLinkSave {
  organizationId: string
  /** Who the import acts as, which the audit log names. */
  actorId: string
  /** Who a new link belongs to. One already brought keeps its owner. */
  ownerId: string
  /** Leaves a link alone once it belongs to anyone but `ownerId`. */
  onlyWhileTheirs: boolean
  item: GleanGoLinkItem
  prior: GleanPriorWrite | null
}

const objectOf = (id: string, fields: SimLinkFields): SourceImportObjectRef => ({
  type: 'sim_link',
  id,
  revision: revisionOf(fields),
})

/** Saved with the link, so there is never one without the other. */
async function recordLinkAudit(
  tx: DbTransaction,
  { organizationId, actorId }: GoLinkSave,
  action: Parameters<typeof simLinkAudit>[0],
  link: SimLinkFields & { id: string },
  ownerId: string | null
): Promise<void> {
  const metadata = {
    ...savedSimLinkMetadata(link),
    organizationId,
    ownerId,
    importedFrom: 'glean',
  }
  await recordAuditOnce(generateShortId(), { actorId, ...simLinkAudit(action, link, metadata) }, tx)
}

/**
 * Makes a new Sim link unless its name is taken. Of the link that has the name only whether it
 * leads to the same place is told, since it may be someone's unlisted one.
 */
async function createLink(
  tx: DbTransaction,
  save: GoLinkSave,
  fields: SimLinkFields
): Promise<SourceImportObjectRef | 'already_in_sim' | 'name_conflict'> {
  const { organizationId, ownerId, item } = save
  for (let attempt = 0; attempt < MAX_NAME_TRIES; attempt++) {
    const id = await insertSimLinkIfFree(tx, organizationId, ownerId, fields, item.createdAt)
    if (id !== null) {
      await recordLinkAudit(tx, save, AuditAction.SIM_LINK_CREATED, { ...fields, id }, ownerId)
      return objectOf(id, fields)
    }
    const taken = await findSimLinkDestination(organizationId, fields.name, tx)
    if (taken) return leadsToTheSame(taken, fields) ? 'already_in_sim' : 'name_conflict'
  }
  return 'name_conflict'
}

/**
 * Brings a go link into Sim, or Glean's newer version of one the import brought before. A link that
 * was deleted or changed in Sim stays as it was left.
 */
export async function saveGoLink(tx: DbTransaction, save: GoLinkSave): Promise<GleanWriteResult> {
  const { organizationId, ownerId, onlyWhileTheirs, item, prior } = save
  const wanted = toSimLinkFields(item)
  if (!prior) {
    if (wanted.refusal) return wanted.refusal
    const created = await createLink(tx, save, wanted.fields)
    return typeof created === 'string'
      ? { outcome: 'skipped', reason: created }
      : { outcome: 'created', object: created, notes: wanted.notes }
  }
  const { id, revision } = prior.object
  const link = await lockSimLink(tx, organizationId, id)
  if (!link) return { outcome: 'deleted_in_sim' }
  const isHandedOn = onlyWhileTheirs && link.createdBy !== ownerId
  if (isHandedOn || revisionOf(link) !== revision) return { outcome: 'kept_sim_edit' }
  if (wanted.refusal) return wanted.refusal
  const object = objectOf(id, wanted.fields)
  if (object.revision === revision) return { outcome: 'unchanged', notes: wanted.notes }
  if (!(await updateSimLinkIfFree(tx, organizationId, id, wanted.fields))) {
    return { outcome: 'skipped', reason: 'name_conflict' }
  }
  await recordLinkAudit(
    tx,
    save,
    AuditAction.SIM_LINK_UPDATED,
    { ...wanted.fields, id },
    link.createdBy
  )
  return { outcome: 'updated', object, notes: wanted.notes }
}
