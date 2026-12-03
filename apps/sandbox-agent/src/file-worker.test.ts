import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { FileWorker } from '@/file-worker'
import { FileOperationError } from '@/files'

/**
 * A stand-in worker that answers every call with the frames `FAKE_REPLY` names, so the daemon
 * can be fed a reply the real worker never sends. Plain JavaScript, framed as `ipc.ts` frames
 * (u32 length, u8 kind, u32 id), so it runs under whichever runtime executes the suite.
 */
const FAKE_WORKER = `
const REPLIES = {
  end: [[4, null]],
  'result-then-end': [[1, '{"size":0}'], [4, null]],
}
const frame = (kind, id, text) => {
  const payload = Buffer.from(text ?? '')
  const header = Buffer.alloc(9)
  header.writeUInt32BE(payload.length, 0)
  header.writeUInt8(kind, 4)
  header.writeUInt32BE(id, 5)
  return Buffer.concat([header, payload])
}
let buffered = Buffer.alloc(0)
process.stdin.on('data', (chunk) => {
  buffered = Buffer.concat([buffered, chunk])
  while (buffered.length >= 9 && buffered.length >= 9 + buffered.readUInt32BE(0)) {
    const kind = buffered.readUInt8(4)
    const id = buffered.readUInt32BE(5)
    buffered = buffered.subarray(9 + buffered.readUInt32BE(0))
    if (kind !== 0) continue
    for (const [replyKind, text] of REPLIES[process.env.FAKE_REPLY]) {
      process.stdout.write(frame(replyKind, id, text))
    }
  }
})
`

const directory = mkdtempSync(path.join(tmpdir(), 'sim-file-worker-'))
const fakeWorker = path.join(directory, 'worker.cjs')
writeFileSync(fakeWorker, FAKE_WORKER)

vi.mock('@/self', () => ({
  AGENT_MODES: { fileWorker: 'file-worker' },
  selfCommand: () => ({ file: process.execPath, args: [fakeWorker] }),
}))

afterAll(() => {
  rmSync(directory, { recursive: true, force: true })
})

function workerReplying(reply: 'end' | 'result-then-end'): FileWorker {
  return new FileWorker({ name: 'user', home: directory }, { FAKE_REPLY: reply })
}

describe('file worker replies', () => {
  it('rejects a call the worker ends without ever settling it', { timeout: 5_000 }, async () => {
    const error = await workerReplying('end')
      .stat('notes.txt')
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(FileOperationError)
  })

  it('rejects a read whose stream ends before its result arrives', { timeout: 5_000 }, async () => {
    const error = await workerReplying('end')
      .read('notes.txt', undefined)
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(FileOperationError)
  })

  it('accepts the stream terminator once the read result has arrived', async () => {
    const { size, body } = await workerReplying('result-then-end').read('notes.txt', undefined)
    expect(size).toBe(0)
    expect(await new Response(body).arrayBuffer()).toEqual(new ArrayBuffer(0))
  })
})
