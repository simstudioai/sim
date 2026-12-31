#!/usr/bin/env bun
/**
 * Exits non-zero when the running Bun is older than the root `packageManager` pin.
 *
 * Before Bun 1.5 there is no built-in linter, so `bun lint` falls through to the root `lint`
 * script, which calls `bun lint` again and recurses forever. The root `lint` script runs this
 * first, which stops every such path (the pre-commit hook, `bun run lint`, `bun run lint:check`).
 */
import path from 'node:path'

const manifest = await Bun.file(path.join(import.meta.dir, '..', 'package.json')).json()
const required = String(manifest.packageManager).replace(/^bun@/, '')

if (Bun.semver.order(Bun.version, required) < 0) {
  console.error(
    `This repo needs Bun ${required} or newer (running ${Bun.version}). Run: bun upgrade`
  )
  process.exit(1)
}
