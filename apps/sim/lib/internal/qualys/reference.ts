/**
 * What each per-device job result status means, from the Patch Management user guide's job
 * result status list, keyed by the lower-cased status name. The API's 5-digit `statusCode`
 * (for example 20740) does not match the guide's 4-digit codes, so the name is the key; a status
 * the guide does not list, such as "Reattempting", has no meaning here.
 *
 * @see https://docs.qualys.com/en/pm/latest/status/job_status_list.htm
 */
const JOB_RESULT_STATUS_MEANINGS: Readonly<Record<string, string>> = {
  'canceled - blackout': 'Canceled on the device because of a blackout window.',
  completed: 'The job finished on the device.',
  'completed with failure': 'The job finished, but some patches or actions failed on the device.',
  downloaded: 'The patch file downloaded to the device.',
  'downloading - failed': 'The patch failed to download to the device.',
  'execution blocked':
    'The job could not start on schedule because another job was running on the device.',
  'job failed': 'The agent hit an error while running the job.',
  'job received': 'The agent downloaded the job and will run it at the scheduled time.',
  'job resumed': 'The device restarted and the agent resumed the job.',
  'job started': 'The agent started the job.',
  'no patch available': 'The job has no patch and no pre- or post-deploy action.',
  'not applicable': "The patch does not apply to the device's operating system version.",
  'not licensed': 'The device has no Patch Management license, so the job was not sent to it.',
  patching: 'The job is running on the device.',
  pending: 'The job is waiting to run on the device.',
  'pending reboot': 'The device is waiting for a reboot to finish a job.',
  'reboot deferred': 'The device user deferred the reboot.',
  rebooted: 'The device restarted after the patch installed.',
  skipped:
    'The job did not run at the scheduled time, because the agent was offline or the run did not apply.',
  'timed out': 'The job ran out of time on the device.',
}

/** The plain-language meaning of a job result status, or `null` for one the guide does not list. */
export function jobResultStatusLabel(status: unknown): string | null {
  if (typeof status !== 'string') return null
  return JOB_RESULT_STATUS_MEANINGS[status.trim().toLowerCase()] ?? null
}

/** A patch failure reason code a job progress report can carry, and what it means. */
export interface QualysPatchFailureReason {
  code: number
  platform: 'Windows' | 'Mac'
  name: string
  meaning: string
}

/**
 * The patch failure reason codes from the Patch Management user guide. No JSON response carries
 * these codes; they appear only in job progress reports, so the report download returns this
 * table beside the file.
 *
 * @see https://docs.qualys.com/en/pm/latest/status/failed_reason_codes_list.htm
 * @see https://docs.qualys.com/en/pm/latest/status/patch_failure_error_codes_for_mac.htm
 */
export const QUALYS_PATCH_FAILURE_REASONS: readonly QualysPatchFailureReason[] = [
  {
    code: 3,
    platform: 'Windows',
    name: 'LanguageDownloadNotAvailable',
    meaning: 'The patch is not available for the selected language.',
  },
  {
    code: 4,
    platform: 'Windows',
    name: 'FileDownloadFailed',
    meaning: 'The vendor patch file failed to download, so it was not installed.',
  },
  {
    code: 5,
    platform: 'Windows',
    name: 'UnspecifiedAgentError',
    meaning: 'An unspecified agent error, such as running out of memory, stopped the deployment.',
  },
  {
    code: 7,
    platform: 'Windows',
    name: 'FileValidationFailed',
    meaning:
      'The vendor patch file is not signed, or its signature failed the validation the content provider requires.',
  },
  {
    code: 8,
    platform: 'Windows',
    name: 'Cancelled',
    meaning: 'The installation was aborted on command.',
  },
  {
    code: 9,
    platform: 'Windows',
    name: 'InstallerFailed',
    meaning: 'The installer failed to deploy the patch.',
  },
  {
    code: 10,
    platform: 'Windows',
    name: 'DeployerProcessCrashed',
    meaning: 'The patch deployment engine stopped unexpectedly.',
  },
  {
    code: 11,
    platform: 'Windows',
    name: 'FileSignatureFailed',
    meaning: 'The vendor patch file failed the signature validation.',
  },
  {
    code: 12,
    platform: 'Windows',
    name: 'FileHashValidationFailed',
    meaning: 'The vendor patch file failed the hash validation.',
  },
  {
    code: 13,
    platform: 'Windows',
    name: 'PatchURLMissing',
    meaning: 'The vendor patch has no download URL.',
  },
  {
    code: 14,
    platform: 'Windows',
    name: 'PatchInstallationSkipped',
    meaning: 'The installation was skipped because the patch window ended.',
  },
  {
    code: 15,
    platform: 'Windows',
    name: 'Failed',
    meaning:
      'The installation failed although the reboot completed; the Windows event log entries give the reason.',
  },
  {
    code: 301,
    platform: 'Mac',
    name: 'LanguageDownloadNotAvailable',
    meaning: 'The patch is not available for the selected language.',
  },
  {
    code: 302,
    platform: 'Mac',
    name: 'FileDownloadFailed',
    meaning: 'The vendor patch file failed to download, so it was not installed.',
  },
  {
    code: 303,
    platform: 'Mac',
    name: 'InstallerFailed',
    meaning: 'The update could not be installed because it was corrupted or not authorized.',
  },
  {
    code: 304,
    platform: 'Mac',
    name: 'PatchURLMissing',
    meaning: 'The vendor patch has no download URL.',
  },
  {
    code: 305,
    platform: 'Mac',
    name: 'FileSignatureFailed',
    meaning: 'The vendor patch file failed the signature validation.',
  },
  {
    code: 306,
    platform: 'Mac',
    name: 'FileHashValidationFailed',
    meaning: 'The vendor patch file failed the hash validation.',
  },
  {
    code: 307,
    platform: 'Mac',
    name: 'VolumeOwnerUserName',
    meaning: 'The volume owner user name is missing or invalid.',
  },
  {
    code: 308,
    platform: 'Mac',
    name: 'VolumeOwnerPassword',
    meaning: 'The volume owner password is missing or invalid.',
  },
  {
    code: 309,
    platform: 'Mac',
    name: 'UnknownError',
    meaning: 'An unknown error during job execution.',
  },
  { code: 310, platform: 'Mac', name: 'PatchWindowOver', meaning: 'The patch window ended.' },
  {
    code: 311,
    platform: 'Mac',
    name: 'PatchDownloadFailedNotEnoughSpace',
    meaning: 'The download failed because the device ran out of disk space.',
  },
  {
    code: 312,
    platform: 'Mac',
    name: 'PatchDownloadCorruptURL',
    meaning: 'The patch download URL is misconfigured.',
  },
  {
    code: 313,
    platform: 'Mac',
    name: 'PatchUserUIConfirmationWaitTimeOver',
    meaning: 'The device user did not confirm the OS update in time, so it was not installed.',
  },
  {
    code: 314,
    platform: 'Mac',
    name: 'PatchDownloadSizeDoesNotMatch',
    meaning: 'Only part of the patch downloaded although the server reported success.',
  },
]
