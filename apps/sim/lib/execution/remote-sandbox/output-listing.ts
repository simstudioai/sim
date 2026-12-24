import {
  resolveSandboxDirectoryEntryPath,
  SANDBOX_OUTPUT_DIR_MAX_DEPTH,
} from '@/lib/execution/remote-sandbox/paths'
import type { SandboxDirectoryEntry } from '@/lib/execution/remote-sandbox/types'

/**
 * A session command can create its output directory and list it itself, saving the two provider
 * requests (a sentinel write before the run, a listing after it) that would otherwise bracket every
 * call. The launcher's PID 1 creates the directory before the command starts, lists it after the
 * command exits, and records the listing in its root-only state file; the Stop receipt every
 * session command already ends with carries it back. The command cannot write that file, so it
 * cannot forge the listing, and its stdout is never parsed for one.
 *
 * Any doubt leaves the listing out and the caller lists the directory through the provider: a
 * killed or timed-out command, a directory the command removed or replaced with a symlink, one too
 * large to report, or a name that is not UTF-8.
 */

/** Above this many entries the launcher reports nothing and the provider listing decides. */
const OUTPUT_LISTING_MAX_ENTRIES = 256

/** Above this many names seen, reported or skipped, the launcher stops walking and reports nothing. */
const OUTPUT_LISTING_MAX_SCANNED = 4096

/** Most bytes of listing the launcher records; a larger one is not reported. */
const OUTPUT_LISTING_MAX_BYTES = 64 * 1024

/**
 * Python run by the session launcher. `make_output_directory` runs as the command's user, so the
 * directory and any missing parents get the owner the provider's file API would give them.
 * `list_outputs` mirrors the provider listing: regular files and directories only, never following
 * a symlink (each directory is opened with `O_NOFOLLOW` relative to its parent), down to
 * {@link SANDBOX_OUTPUT_DIR_MAX_DEPTH} path segments, so a directory at that depth still reaches the
 * harvest's truncation check. It returns None whenever it cannot report the whole directory.
 */
export const OUTPUT_LISTING_PYTHON = `
def make_output_directory(directory, enter):
    pid = os.fork()
    if pid == 0:
        code = 1
        try:
            enter()
            os.makedirs(directory, 0o755, exist_ok=True)
            code = 0
        finally:
            os._exit(code)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 0

def list_outputs(directory):
    entries = []
    scanned = [0]
    def visit(fd, prefix, depth):
        with os.scandir(fd) as found:
            for entry in found:
                scanned[0] += 1
                if scanned[0] > ${OUTPUT_LISTING_MAX_SCANNED}:
                    raise OverflowError()
                name = prefix + entry.name
                name.encode('utf-8')
                if entry.is_dir(follow_symlinks=False):
                    kind = 'd'
                elif entry.is_file(follow_symlinks=False):
                    kind = 'f'
                else:
                    continue
                entries.append([name, kind, entry.stat(follow_symlinks=False).st_size])
                if len(entries) > ${OUTPUT_LISTING_MAX_ENTRIES}:
                    raise OverflowError()
                if kind == 'd' and depth < ${SANDBOX_OUTPUT_DIR_MAX_DEPTH}:
                    child = os.open(entry.name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
                    try:
                        visit(child, name + '/', depth + 1)
                    finally:
                        os.close(child)
    try:
        root = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            visit(root, '', 1)
        finally:
            os.close(root)
    except Exception:
        return None
    return entries if len(json.dumps(entries)) <= ${OUTPUT_LISTING_MAX_BYTES} else None
`

function isListedEntry(value: unknown): value is [string, 'f' | 'd', number] {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    typeof value[0] === 'string' &&
    (value[1] === 'f' || value[1] === 'd') &&
    Number.isSafeInteger(value[2]) &&
    value[2] >= 0
  )
}

/**
 * Turns the listing a Stop receipt carried into directory entries, or undefined unless every entry
 * is well formed and resolves inside `directory` to exactly the name reported.
 */
export function parseOutputListing(
  directory: string,
  listed: unknown
): SandboxDirectoryEntry[] | undefined {
  if (!Array.isArray(listed)) return undefined
  const entries: SandboxDirectoryEntry[] = []
  for (const value of listed) {
    if (!isListedEntry(value)) return undefined
    const [name, kind, size] = value
    const resolved = name.startsWith('/') ? null : resolveSandboxDirectoryEntryPath(directory, name)
    if (!resolved || resolved.relativePath !== name) return undefined
    entries.push({ ...resolved, kind: kind === 'd' ? 'directory' : 'file', size })
  }
  return entries
}
