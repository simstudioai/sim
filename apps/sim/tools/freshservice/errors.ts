import { toArray, toRecord } from '@sim/utils/object'

/** The documented codes that mean the key is valid but its agent or plan lacks access. */
const VALID_KEY_CODES: ReadonlySet<unknown> = new Set(['access_denied', 'require_feature'])

/** Whether an error proves the API key signed in, so it can be saved. */
export function isFreshserviceAccessError(data: unknown): boolean {
  const { code, errors } = toRecord(data)
  return [code, ...toArray(errors).map((entry) => toRecord(entry).code)].some((value) =>
    VALID_KEY_CODES.has(value)
  )
}
