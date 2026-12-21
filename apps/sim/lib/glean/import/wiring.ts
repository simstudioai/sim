import { db } from '@sim/db'
import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import { artifactFileWriter } from '@/lib/glean/import/files/artifact-writer'
import { chatFileWriter } from '@/lib/glean/import/files/chat'
import { projectPageWriter } from '@/lib/glean/import/files/project'
import { projectFileWriter } from '@/lib/glean/import/files/project-file-writer'
import { type GleanKindImport, importWith } from '@/lib/glean/import/kinds'
import { organizationLinkKind } from '@/lib/glean/import/links/organization-writer'
import { goLinkWriter } from '@/lib/glean/import/links/writer'
import { meetingWriter } from '@/lib/glean/import/meetings/writer'
import { memoryKind } from '@/lib/glean/import/memories/store'
import { signedInGlean } from '@/lib/glean/import/signed-in-source'
import type { GleanImportSource } from '@/lib/glean/import/source'
import { isMeetingsEnabled } from '@/lib/meetings/feature-flag'
import { isSearchOnlyMember } from '@/lib/organizations/members/seat-class'
import { isSimLinksEnabled } from '@/lib/sim-links/feature-flag'

/** The one place that says where Glean is read from and which kinds Sim can write. */
export const gleanImportWiring: {
  source: GleanImportSource
  /** In the order they are brought in: what people would miss most comes first. */
  kinds: readonly GleanKindImport[]
  /** What the organization's own import brings, with writers of their own. */
  organizationKinds: readonly GleanKindImport[]
} = {
  source: signedInGlean,
  kinds: [
    importWith(meetingWriter, {
      isAvailable: async (organizationId, userId) =>
        (await isMeetingsEnabled(organizationId)) &&
        !(await isSearchOnlyMember(db, organizationId, userId)),
    }),
    importWith(artifactFileWriter),
    importWith(goLinkWriter, { isAvailable: isSimLinksEnabled }),
    importWith(projectFileWriter),
    importWith(agentFileWriter),
    importWith(chatFileWriter),
    importWith(projectPageWriter),
    // Last, since an outage of Sim's memory makes a run wait, and nothing else needs it.
    memoryKind,
  ],
  organizationKinds: [organizationLinkKind],
}
