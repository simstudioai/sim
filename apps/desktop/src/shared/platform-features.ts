/**
 * What the shell ships on each operating system. The preload (which bridge
 * surfaces exist) and the IPC channel specs (`platformFeature`, which channels
 * are registered) both read this one table, so a surface cannot be exposed on
 * one side and refused on the other. Main also reads it for computer use, the
 * Help menu search field, and tmux.
 *
 * Computer use additionally needs a recent macOS; that version check stays
 * with the service that knows the OS release. Meetings checks it here, since
 * the hosted page offers to record only where the surface exists.
 */
export interface DesktopFeatures {
  computerUse: boolean
  /** The native macOS Help menu search field. */
  helpSearch: boolean
  /** Terminal.app and iTerm2 color profiles. */
  terminalThemes: boolean
  /** Chrome cookie and password import. */
  browserImport: boolean
  /**
   * Copying a saved password to the system clipboard. Off on Windows, where
   * Clipboard History and the cloud clipboard keep the text after Sim clears it.
   */
  passwordCopy: boolean
  /**
   * Attaching the agent to tmux running in a terminal. Off on Windows: attaching matches tmux
   * clients to the shell through POSIX ttys and `ps`, and an MSYS or Cygwin tmux on PATH lives in
   * a process and path world the Windows shell is not part of.
   */
  tmux: boolean
  /** Recording meetings, whose call audio needs the system audio capture of macOS 14.2. */
  meetings: boolean
}

const MAC_FEATURES: Omit<DesktopFeatures, 'meetings'> = {
  computerUse: true,
  helpSearch: true,
  terminalThemes: true,
  browserImport: true,
  passwordCopy: true,
  tmux: true,
}

const WINDOWS_FEATURES: DesktopFeatures = {
  computerUse: false,
  helpSearch: false,
  terminalThemes: false,
  browserImport: false,
  passwordCopy: false,
  tmux: false,
  meetings: false,
}

/** Linux is unpackaged: macOS's surfaces minus the macOS-only ones. */
const LINUX_FEATURES: DesktopFeatures = {
  computerUse: false,
  helpSearch: false,
  terminalThemes: false,
  browserImport: false,
  passwordCopy: true,
  tmux: true,
  meetings: false,
}

const MEETINGS_MIN_MACOS = [14, 2] as const

function hasMeetingAudio(macosVersion: string): boolean {
  const [major = 0, minor = 0] = macosVersion.split('.').map(Number)
  const [minMajor, minMinor] = MEETINGS_MIN_MACOS
  return major > minMajor || (major === minMajor && minor >= minMinor)
}

/** The desktop surfaces available on `platform`, at the OS version Electron reports. */
export function desktopFeatures(
  platform: NodeJS.Platform,
  osVersion: string = process.getSystemVersion?.() ?? ''
): DesktopFeatures {
  if (platform === 'darwin') return { ...MAC_FEATURES, meetings: hasMeetingAudio(osVersion) }
  return platform === 'win32' ? WINDOWS_FEATURES : LINUX_FEATURES
}
