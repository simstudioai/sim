const ENVIRONMENT_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Refuses environment variables a process cannot receive intact: a name outside the portable
 * shell set, or a value containing NUL (which `execve` would silently truncate).
 */
export function assertSafeProcessEnvironment(envs: Record<string, string> | undefined): void {
  for (const [name, value] of Object.entries(envs ?? {})) {
    if (!ENVIRONMENT_NAME_PATTERN.test(name)) {
      throw new Error(
        'Sandbox environment variable names must start with a letter or underscore and contain only letters, numbers, and underscores'
      )
    }
    if (value.includes('\0')) {
      throw new Error('Sandbox environment variable values may not contain null bytes')
    }
  }
}
