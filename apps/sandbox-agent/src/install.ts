import { chmod, copyFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { generateShortId } from '@sim/utils/id'

/** True when running as a `bun build --compile` binary rather than from source. */
export function isCompiledBinary(): boolean {
  return Bun.main.startsWith('/$bunfs/')
}

/**
 * Copies this binary to `destination` (staged beside it, then renamed) with mode 0755. The agent
 * image has no shell or `cp`, so a Kubernetes init container runs
 * `/sim-sandbox-agent install /opt/sim-agent/sim-sandbox-agent` to hand the binary to the sandbox
 * container through a shared volume, letting any image run the agent without baking it in.
 */
export async function installSelf(destination: string): Promise<void> {
  if (!isCompiledBinary()) throw new Error('install runs only from the compiled agent binary')
  if (!path.isAbsolute(destination)) throw new Error('install needs an absolute destination path')
  const staged = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${generateShortId(12)}`
  )
  try {
    await copyFile(process.execPath, staged)
    await chmod(staged, 0o755)
    await rename(staged, destination)
  } finally {
    await rm(staged, { force: true })
  }
}
