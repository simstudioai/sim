import { resolve } from 'node:path'

/** The helper `scripts/build-native.ts` compiled; from source there is no bundle beside it. */
export function windowsHelperPath(): string {
  return resolve(__dirname, '../../dist/native/SimHelper.exe')
}
