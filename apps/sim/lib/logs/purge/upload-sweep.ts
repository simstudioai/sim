import { isRecordLike } from '@sim/utils/object'
import {
  continueOutboxHandler,
  deferOutboxHandler,
  type OutboxHandler,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { UPLOAD_SWEEP_EVENT } from '@/lib/logs/purge/upload-sweep-event'
import { sweepStoragePrefix } from '@/lib/uploads/core/prefix-sweep'

/** The folder of one upload, a level below its run's, which may still hold a value others use. */
const UPLOAD_FOLDER = /^execution(\/[^/]+){4}\/$/

/** Deletes what an upload link wrote after the purge that deleted its file. */
const sweepUpload: OutboxHandler<unknown> = async (payload, context) => {
  if (
    !isRecordLike(payload) ||
    typeof payload.folder !== 'string' ||
    !UPLOAD_FOLDER.test(payload.folder)
  )
    throw new Error('Invalid purged upload folder')
  const sweep = await sweepStoragePrefix(payload.folder, 'execution', context)
  if (sweep === 'continue') return continueOutboxHandler('Continuing purged upload sweep')
  if (sweep === 'stalled') return deferOutboxHandler('Purged upload sweep removed nothing')
}

export const uploadSweepOutboxHandlers = {
  [UPLOAD_SWEEP_EVENT]: sweepUpload,
} satisfies OutboxHandlerRegistry
