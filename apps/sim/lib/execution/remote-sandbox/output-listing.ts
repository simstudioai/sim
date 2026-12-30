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
 * killed or timed-out command, a directory the command removed or replaced with a symlink, a
 * symlink inside it, one too large to report, or a name that is not UTF-8.
 */

/** Above this many entries the launcher reports nothing and the provider listing decides. */
const OUTPUT_LISTING_MAX_ENTRIES = 256

/** Above this many names seen, reported or skipped, the launcher stops walking and reports nothing. */
const OUTPUT_LISTING_MAX_SCANNED = 4096

/** Most bytes of listing the launcher records; a larger one is not reported. */
const OUTPUT_LISTING_MAX_BYTES = 64 * 1024

/**
 * Python run by the session launcher, which defines `locked` and `save` for its state file.
 *
 * Both filesystem steps run in a child that has dropped to the command's user (`enter`), never as
 * root: `make_output_directory` gives the directory and any missing parents that user as owner, and
 * the walk can read nothing that user cannot, even if earlier code in the workbench swapped a parent
 * for a symlink. That is stricter than the provider's file API, which lists as root: wherever the
 * walk cannot report the whole tree, the harvest falls back to that API, as before.
 *
 * The walk mirrors the provider listing: regular files and directories, skipping other special
 * files, down to {@link SANDBOX_OUTPUT_DIR_MAX_DEPTH} path segments, so a directory at that depth
 * still reaches the harvest's truncation check. It never follows a symlink (each directory is
 * opened with `O_NOFOLLOW` relative to its parent); the provider listing does, so a symlink
 * anywhere in the tree leaves the listing to the provider. `list_outputs` returns None whenever it
 * cannot report the whole directory, and `record_outputs` saves the listing for the Stop receipt
 * without ever failing the command whose exit status the launcher still has to report.
 */
export const OUTPUT_LISTING_PYTHON = `
def as_user(enter, work):
    reader, writer = os.pipe()
    pid = os.fork()
    if pid == 0:
        code = 1
        try:
            os.close(reader)
            enter()
            output = work()
            while output:
                output = output[os.write(writer, output):]
            code = 0
        finally:
            os._exit(code)
    os.close(writer)
    chunks = []
    size = 0
    with os.fdopen(reader, 'rb') as source:
        while size <= ${OUTPUT_LISTING_MAX_BYTES}:
            chunk = source.read(65536)
            if not chunk:
                break
            chunks.append(chunk)
            size += len(chunk)
        if size > ${OUTPUT_LISTING_MAX_BYTES}:
            os.kill(pid, signal.SIGKILL)
    succeeded = os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 0
    return b''.join(chunks) if succeeded and size <= ${OUTPUT_LISTING_MAX_BYTES} else None

def make_output_directory(directory, enter):
    try:
        return as_user(enter, lambda: os.makedirs(directory, 0o755, exist_ok=True) or b'') is not None
    except Exception:
        return False

def walk_outputs(directory):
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
                if entry.is_symlink():
                    raise ValueError('the provider listing follows symlinks')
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
    root = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        visit(root, '', 1)
    finally:
        os.close(root)
    return json.dumps(entries).encode()

def list_outputs(directory, enter):
    output = as_user(enter, lambda: walk_outputs(directory))
    try:
        listed = json.loads(output) if output else None
    except ValueError:
        return None
    return listed if isinstance(listed, list) else None

def record_outputs(directory, enter):
    try:
        listed = list_outputs(directory, enter)
        if listed is None:
            return
        with locked() as state:
            state['outputs'] = listed
            save(state)
    except Exception:
        pass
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
