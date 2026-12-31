import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { shell } from 'electron'

const logger = createLogger('PrivacySettings')

const MICROPHONE_SETTINGS_URLS: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone',
}

const CALL_AUDIO_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_AudioCapture'

/** Opens the native microphone privacy pane without accepting a renderer-provided URL. */
export async function openMicrophoneSettings(
  platform: NodeJS.Platform = process.platform
): Promise<boolean> {
  const settingsUrl = MICROPHONE_SETTINGS_URLS[platform]
  if (!settingsUrl) return false

  try {
    await shell.openExternal(settingsUrl)
    return true
  } catch (error) {
    logger.warn('Could not open microphone privacy settings', {
      error: getErrorMessage(error),
      platform,
    })
    return false
  }
}

/** Opens the macOS pane where Sim is allowed to hear what other apps play. */
export async function openCallAudioSettings(): Promise<boolean> {
  try {
    await shell.openExternal(CALL_AUDIO_SETTINGS_URL)
    return true
  } catch (error) {
    logger.warn('Could not open call audio privacy settings', { error: getErrorMessage(error) })
    return false
  }
}
