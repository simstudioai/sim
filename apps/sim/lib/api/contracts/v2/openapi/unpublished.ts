import {
  filesAuditOpenApiDocument,
  unpublishedFileCopyOpenApiRoutes,
} from '@/lib/api/contracts/v2/openapi/files-audit'
import { meetingOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/meetings'
import { projectFileDownloadOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-file-downloads'
import { projectFileFolderOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-file-folders'
import { projectFileShareOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-file-shares'
import { projectFileUploadOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-file-uploads'
import { projectFileVersionOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-file-versions'
import { projectFileOpenApiRoutes } from '@/lib/api/contracts/v2/openapi/project-files'
import { resourcesOpenApiDocument } from '@/lib/api/contracts/v2/openapi/resources'

/**
 * Launch-ready definitions of routes that run before their feature is released, each with the
 * document its routes join at launch.
 */
export const unpublishedDocumentation = [
  {
    reason:
      'Project files are unreleased. Publish these routes and the Projects CLI documentation together at launch.',
    document: {
      ...filesAuditOpenApiDocument,
      routes: [
        ...unpublishedFileCopyOpenApiRoutes,
        ...projectFileDownloadOpenApiRoutes,
        ...projectFileOpenApiRoutes,
        ...projectFileVersionOpenApiRoutes,
        ...projectFileFolderOpenApiRoutes,
        ...projectFileUploadOpenApiRoutes,
        ...projectFileShareOpenApiRoutes,
      ],
    },
  },
  {
    reason:
      'Meetings are unreleased. Publish these routes and the Meetings CLI documentation together at launch.',
    document: { ...resourcesOpenApiDocument, routes: meetingOpenApiRoutes },
  },
]
