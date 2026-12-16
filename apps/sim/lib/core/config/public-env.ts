import { DEPLOYMENT_SHAPE_ATTRIBUTE } from '@/lib/core/config/deployment-projection'
import { resolveServerDeploymentShape } from '@/lib/core/config/deployment-shape.server'
import { PUBLIC_ENV_ATTRIBUTE } from '@/lib/core/config/env'

export function readPublicEnv(): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => /^NEXT_PUBLIC_/i.test(key))
  )
}

/**
 * Props to spread onto the `<html>` element so the public env is readable by any
 * client code that can run at all.
 *
 * The script in `app/_shell/public-env-script` is rendered from the component tree and
 * therefore lands at the end of `<head>`, well after the `<script async>` bootstrap tags
 * React emits in the preamble — see {@link PUBLIC_ENV_ATTRIBUTE} for the full ordering
 * argument and why that gap is reachable. `<html>` is the document's first tag,
 * so its attributes are parsed before any script exists to read them.
 *
 * Read fresh rather than from a boot-time snapshot so the one helper serves both
 * deployment modes: self-hosted images re-inject env per deploy without a rebuild. On
 * hosted the two reads are the same values, because nothing mutates `process.env` after
 * boot.
 */
export function publicEnvHtmlAttributes(): Record<string, string> {
  return { [PUBLIC_ENV_ATTRIBUTE]: JSON.stringify(readPublicEnv()) }
}

/**
 * Props to spread onto the `<html>` element carrying the server-resolved deployment
 * shape, which the browser reads instead of rebuilding deployment configuration from
 * `NEXT_PUBLIC_*` twins. Rides on `<html>` for the same ordering reason as
 * {@link publicEnvHtmlAttributes}; see `@/lib/core/config/deployment-projection`.
 *
 * Every field is visible to any visitor, signed in or not, so the shape must never
 * carry a secret, URL, or identifier (`deployment-shape.test.ts` guards this). It
 * relies on the same dynamic-root guarantee as {@link PUBLIC_ENV_ATTRIBUTE}: a
 * prerendered page would carry build-time values instead of the running config.
 */
export function deploymentShapeHtmlAttributes(): Record<string, string> {
  return { [DEPLOYMENT_SHAPE_ATTRIBUTE]: JSON.stringify(resolveServerDeploymentShape()) }
}
