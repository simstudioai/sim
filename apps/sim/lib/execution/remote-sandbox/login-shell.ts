/**
 * Carries a caller's `PATH` through a login shell. `bash -l` sources `/etc/profile`, which on
 * Debian resets `PATH`, so the value travels under an alias variable and is restored after
 * startup, before the command runs. The value is never inlined into the command text, so it is
 * never parsed as shell. Shared by every provider that starts commands as `bash -l -c` (E2B's
 * `commands.run`, the sandbox agent).
 */
export function preserveLoginShellPath(
  command: string,
  envs: Record<string, string> | undefined,
  aliasPrefix: string
): { command: string; envs?: Record<string, string> } {
  if (!envs || !Object.hasOwn(envs, 'PATH')) return { command, ...(envs ? { envs } : {}) }

  let pathAlias = aliasPrefix
  while (Object.hasOwn(envs, pathAlias)) pathAlias += '_'

  const { PATH, ...rest } = envs
  return {
    command: `export PATH="$${pathAlias}"; unset ${pathAlias}\n${command}`,
    envs: { ...rest, [pathAlias]: PATH },
  }
}
