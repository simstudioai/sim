import type { Json, ResourceKeyResolver, ResourceKind } from '@sim/workflow-code'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace/file-manager'
import { isBuiltinSkillId } from '@/lib/workflows/skills/builtin-skills'
import { workspaceFileSourcePath } from '@/lib/workspace-files/folder-display-path'

/** The fields of a live workspace file a resolver reads. */
type ResolvableFile = Pick<
  WorkspaceFileRecord,
  'id' | 'key' | 'name' | 'path' | 'size' | 'type' | 'folderPath'
>

/** The resources one resolver answers for, however they were loaded. */
interface ResolvedResources {
  /** The key bound to a live keyed resource's id, `null` when none (never asked about files). */
  keyOf(kind: ResourceKind, id: string): string | null
  /** The live keyed resource a key names, `null` when none (never asked about files). */
  idOf(kind: ResourceKind, key: string): string | null
  /** The current name of a resolved workspace skill, `null` when unknown. */
  skillName(id: string): string | null
  /** The live workspace files a `file(...)` path or a stored upload object may name. */
  files: Iterable<ResolvableFile>
}

/** What a file-upload field stores for a workspace file, as the editor's workspace file picker writes it. */
function uploadedFile(file: ResolvableFile): Json {
  return {
    name: file.name,
    path: file.path,
    key: file.key,
    size: file.size,
    type: file.type,
    id: file.id,
    ...(file.folderPath ? { folderPath: file.folderPath } : {}),
  }
}

/**
 * The {@link ResourceKeyResolver} over `resolved`: keyed kinds through `keyOf`/`idOf`, a workspace
 * file by its source path (`file('docs/a.pdf')`) from the id or storage key a stored upload object
 * carries, and back to the object the picker stores (`uploadOf`). Built-in skills answer
 * `isBuiltin`, and a resolved skill's name comes from `skillName`.
 *
 * The server's `loadResourceKeyResolver` and the round-trip test resolvers both build on this, so
 * a test resolver cannot drift from production semantics.
 */
export function resourceKeyResolver(resolved: ResolvedResources): ResourceKeyResolver {
  const filesByPath = new Map<string, ResolvableFile>()
  for (const file of resolved.files) {
    const path = workspaceFileSourcePath(file)
    if (path !== null) filesByPath.set(path, file)
  }
  const pathByStored = new Map(
    [...filesByPath].flatMap(([path, file]) => [
      [file.id, path],
      [file.key, path],
    ])
  )
  return {
    toKey: (kind, id) =>
      kind === 'file' ? (pathByStored.get(id) ?? null) : resolved.keyOf(kind, id),
    toId: (kind, key) =>
      kind === 'file' ? (filesByPath.get(key)?.id ?? null) : resolved.idOf(kind, key),
    nameOf: (kind, id) => (kind === 'skill' ? resolved.skillName(id) : null),
    isBuiltin: (kind, id) => kind === 'skill' && isBuiltinSkillId(id),
    uploadOf: (path) => {
      const file = filesByPath.get(path)
      return file ? uploadedFile(file) : null
    },
  }
}
