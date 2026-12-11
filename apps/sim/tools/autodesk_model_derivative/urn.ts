const MODEL_DERIVATIVE_URN_PATTERN = /^[A-Za-z0-9_-]+$/

/**
 * The Model Derivative `{urn}` for a raw APS URN, such as an OSS object ID
 * (`urn:adsk.objects:os.object:<bucketKey>/<objectKey>`) or a Data Management version ID:
 * URL-safe base64 with no padding, the form APS samples use and safe in both a path and a body.
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/jobs/job-POST/
 */
export function objectIdToModelDerivativeUrn(objectId: string): string {
  return Buffer.from(objectId, 'utf8').toString('base64url')
}

/**
 * Accepts either a raw APS URN (anything starting with `urn:`, encoded here) or an already
 * encoded Model Derivative URN (standard or URL-safe base64, padded or not), and returns the
 * unpadded URL-safe form.
 */
export function toModelDerivativeUrn(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) throw new Error('A Model Derivative URN or OSS object ID is required')
  if (/^urn:/i.test(trimmed)) return objectIdToModelDerivativeUrn(trimmed)
  const normalized = trimmed.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  if (!MODEL_DERIVATIVE_URN_PATTERN.test(normalized)) {
    throw new Error(
      'URN must be a base64-encoded Model Derivative URN or a raw object ID such as urn:adsk.objects:os.object:<bucketKey>/<objectKey>'
    )
  }
  return normalized
}

/**
 * The raw APS URN (`urn:...`) for either form {@link toModelDerivativeUrn} accepts: the form the
 * Specify References body uses for the top-level design and each referenced file.
 *
 * @see https://aps.autodesk.com/en/docs/model-derivative/v2/reference/http/urn-references-POST/
 */
export function toRawApsUrn(value: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (/^urn:/i.test(trimmed)) return trimmed
  const decoded = Buffer.from(toModelDerivativeUrn(trimmed), 'base64url').toString('utf8')
  if (!/^urn:/i.test(decoded)) {
    throw new Error(
      'URN must be an object ID such as urn:adsk.objects:os.object:<bucketKey>/<objectKey>, or its base64 encoding'
    )
  }
  return decoded
}
