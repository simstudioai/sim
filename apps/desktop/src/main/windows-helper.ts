import { join } from 'node:path'

/**
 * `SimHelper.exe`, built from `native/windows-helper.cs`: answers what Sim has to ask Windows and
 * Node cannot. It ships beside the asar archive, which Windows cannot run a program from.
 */
export function windowsHelperPath(): string {
  return join(__dirname, 'native', 'SimHelper.exe').replace('app.asar', 'app.asar.unpacked')
}
