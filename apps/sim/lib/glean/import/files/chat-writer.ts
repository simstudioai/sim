import { renderChat } from '@/lib/glean/import/files/chat'
import { singleFileWriter } from '@/lib/glean/import/files/single-file-writer'

/** Brings an Assistant chat into Sim as a file to read. It never makes a Sim chat. */
export const chatFileWriter = singleFileWriter({ kind: 'chat', render: renderChat })
