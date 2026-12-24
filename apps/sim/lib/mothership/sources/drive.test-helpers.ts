import type { FakeProviders, FakeRequest } from '@/lib/mothership/sources/fixtures.test-helpers'

const FOLDER = 'application/vnd.google-apps.folder'

export interface FakeFile {
  id: string
  name: string
  mimeType: string
  version: string
  /** The tokens of those it is shared with. */
  readers: string[]
  text: string
  parents?: string[]
  driveId?: string
}

interface SharedDrive {
  id: string
  name: string
  members: string[]
}

/** Google Drive as each person sees it: what is shared with them, at Google's own addresses. */
export class FakeDrive {
  files: FakeFile[] = []
  drives: SharedDrive[] = []
  /** Answers a call with this instead, or runs first when it answers nothing. */
  refuse?: (request: FakeRequest) => Response | undefined | Promise<Response | undefined>

  constructor(providers: FakeProviders) {
    providers.on(
      'www.googleapis.com',
      async (request) => (await this.refuse?.(request)) ?? this.answer(request)
    )
  }

  add(file: Pick<FakeFile, 'id' | 'readers'> & Partial<FakeFile>): FakeFile {
    const added = {
      name: file.id,
      mimeType: 'text/plain',
      version: '1',
      text: `Text of ${file.id}`,
      ...file,
    }
    this.files.push(added)
    return added
  }

  addFolder(folder: Pick<FakeFile, 'id' | 'readers'> & Partial<FakeFile>): FakeFile {
    return this.add({ ...folder, mimeType: FOLDER, text: '' })
  }

  private answer({ url, token }: FakeRequest): unknown {
    if (url.pathname.endsWith('/drives'))
      return {
        drives: this.drives
          .filter(({ members }) => members.includes(token))
          .map(({ id, name }) => ({ id, name })),
      }
    const visible = this.files.filter(({ readers }) => readers.includes(token))
    const shown = ({ readers, text, ...file }: FakeFile) => file
    const id = url.pathname.match(/\/files\/([^/]+)/)?.[1]
    if (!id) {
      const kind = url.searchParams.get('q')?.match(/mimeType = '([^']+)'/)?.[1]
      return { files: visible.filter(({ mimeType }) => !kind || mimeType === kind).map(shown) }
    }
    const file = visible.find((candidate) => candidate.id === id)
    if (!file)
      return Response.json({ error: { code: 404, message: 'File not found' } }, { status: 404 })
    return url.searchParams.get('alt') ? new Response(file.text) : shown(file)
  }
}
