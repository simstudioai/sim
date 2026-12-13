import { describe, expect, it } from 'vitest'
import { groupForkFilesIntoFolders } from '@/ee/workspace-forking/components/fork-file-tree/fork-file-tree'

describe('groupForkFilesIntoFolders', () => {
  it('treats a file whose folder was deleted (id set, name null) as a root file', () => {
    const { folders, rootFiles } = groupForkFilesIntoFolders([
      { id: 'f1', label: 'orphan.png', folderId: 'fld-deleted', folderName: null },
    ])
    expect(folders).toEqual([])
    expect(rootFiles.map((file) => file.id)).toEqual(['f1'])
  })
})
