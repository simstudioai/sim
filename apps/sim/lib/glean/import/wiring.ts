import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import { chatFileWriter } from '@/lib/glean/import/files/chat-writer'
import { projectFileWriter } from '@/lib/glean/import/files/project-file-writer'
import { projectWriter } from '@/lib/glean/import/files/project-writer'
import { gleanFileWriter } from '@/lib/glean/import/files/writer'
import { type GleanKindImport, importWith } from '@/lib/glean/import/kinds'
import { organizationLinkKind } from '@/lib/glean/import/links/organization-writer'
import { goLinkWriter } from '@/lib/glean/import/links/writer'
import { memoryKind } from '@/lib/glean/import/memories/store'
import { type GleanImportSource, GleanSignInError } from '@/lib/glean/import/source'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'

/** Until the Glean connector is joined here no organization has Glean, so nothing can start. */
const noGlean: GleanImportSource = {
  isRegistered: async () => false,
  connection: async () => 'not_registered',
  open: async () => {
    throw new GleanSignInError('not_registered')
  },
}

/** The one place that says where Glean is read from and which kinds Sim can write. */
export const gleanImportWiring: {
  source: GleanImportSource
  /** In the order they are brought in: what people would miss most comes first. */
  kinds: readonly GleanKindImport[]
  /** What the organization's own import brings, with writers of their own. */
  organizationKinds: readonly GleanKindImport[]
} = {
  source: noGlean,
  kinds: [
    importWith(gleanFileWriter),
    importWith(goLinkWriter, { isAvailable: isSimLinksEnabled }),
    importWith(projectFileWriter),
    importWith(agentFileWriter),
    importWith(chatFileWriter),
    importWith(projectWriter),
    /** Last, since an outage of Sim's memory makes a run wait, and nothing else needs it. */
    memoryKind,
  ],
  organizationKinds: [organizationLinkKind],
}
