/**
 * Every production Databricks control-plane DNS zone. All but `.cloud.databricks.mil` mirror
 * `ALL_ENVS` in the Databricks SDK (`databricks/sdk/environments.py`); the DoD zone comes from the
 * Databricks AWS GovCloud docs. The SDK's `.dev.*`/`.staging.*` zones are internal and
 * deliberately omitted; the ones that are subdomains of a zone listed here (e.g.
 * `.staging.cloud.databricks.com`) match by suffix anyway. `.databricks.com` admits workspace
 * custom URLs (`acme.databricks.com`) and subsumes the AWS and GCP zones, which stay listed so
 * the rejection message names them.
 */
export const DATABRICKS_ALLOWED_HOST_SUFFIXES = [
  '.cloud.databricks.com',
  '.cloud.databricks.us',
  '.cloud.databricks.mil',
  '.gcp.databricks.com',
  '.databricks.com',
  '.azuredatabricks.net',
  '.databricks.azure.us',
  '.databricks.azure.cn',
] as const

/** Whether a hostname is a Databricks workspace's, by the same zones the SSRF check admits. */
export function isDatabricksHostname(hostname: string): boolean {
  const host = hostname.toLowerCase()
  return DATABRICKS_ALLOWED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))
}
