import { toRecord } from '@sim/utils/object'
import {
  ApplyFileEdit,
  Ffmpeg,
  GenerateAudio,
  GenerateImage,
  GenerateVideo,
  Knowledge,
  PrepareFileEdit,
  RunFunction,
} from '@/lib/mothership/generated/tool-catalog-v1'
import type { MothershipResourceType, MothershipResourceUpdate } from './types'

type ChatResource = MothershipResourceUpdate
type ResourceType = MothershipResourceType

const RESOURCE_TOOL_NAMES: Set<string> = new Set([
  PrepareFileEdit.id,
  ApplyFileEdit.id,
  RunFunction.id,
  Knowledge.id,
  GenerateImage.id,
  GenerateVideo.id,
  GenerateAudio.id,
  Ffmpeg.id,
])

export function isResourceToolName(toolName: string): boolean {
  return RESOURCE_TOOL_NAMES.has(toolName)
}

function getWorkspaceFileTarget(
  params: Record<string, unknown> | undefined
): Record<string, unknown> {
  return toRecord(params?.target)
}

const READ_ONLY_KNOWLEDGE_ACTIONS = new Set(['listed', 'queried'])

/**
 * Extracts resource descriptors from a tool execution result.
 * Returns one or more resources for tools that create/modify workspace entities.
 * Read-only operations are excluded to avoid unnecessary cache invalidation.
 */
export function extractResourcesFromToolResult(toolName: string, output: unknown): ChatResource[] {
  if (!isResourceToolName(toolName)) return []

  const result = toRecord(output)
  const data = toRecord(result.data)

  switch (toolName) {
    case ApplyFileEdit.id:
    case PrepareFileEdit.id: {
      const file = toRecord(data.file)
      if (file.id) {
        return [{ type: 'file', id: file.id as string, title: (file.name as string) || 'File' }]
      }
      const fileId = (data.fileId as string) ?? (data.id as string)
      if (fileId) {
        const fileName = (data.fileName as string) || (data.name as string) || 'File'
        return [{ type: 'file', id: fileId, title: fileName }]
      }
      return []
    }

    case RunFunction.id: {
      if (result.tableId) {
        return [
          {
            type: 'table',
            id: result.tableId as string,
            title: (result.tableName as string) || 'Table',
          },
        ]
      }
      if (result.fileId) {
        return [
          {
            type: 'file',
            id: result.fileId as string,
            title: (result.fileName as string) || 'File',
          },
        ]
      }
      return []
    }

    case GenerateImage.id:
    case GenerateVideo.id:
    case GenerateAudio.id:
    case Ffmpeg.id: {
      // ffmpeg's probe op writes no file (no fileId) → no resource/auto-open.
      if (result.fileId) {
        return [
          {
            type: 'file',
            id: result.fileId as string,
            title: (result.fileName as string) || 'Generated File',
          },
        ]
      }
      return []
    }

    case Knowledge.id: {
      const action = data.action as string | undefined
      if (READ_ONLY_KNOWLEDGE_ACTIONS.has(action ?? '')) return []

      const kbArray = data.knowledge_bases as Array<Record<string, unknown>> | undefined
      if (!Array.isArray(kbArray)) return []
      const resources: ChatResource[] = []
      for (const kb of kbArray) {
        const id = kb.id as string | undefined
        if (id) {
          resources.push({
            type: 'knowledgebase',
            id,
            title: (kb.name as string) || 'Knowledge Base',
          })
        }
      }
      return resources
    }

    default:
      return []
  }
}

const DELETE_CAPABLE_TOOL_RESOURCE_TYPE: Record<string, ResourceType> = {
  [PrepareFileEdit.id]: 'file',
}

export function hasDeleteCapability(toolName: string): boolean {
  return toolName in DELETE_CAPABLE_TOOL_RESOURCE_TYPE
}

/**
 * Extracts resource descriptors from a tool execution result when the tool
 * performed a deletion. Returns one or more deleted resources for tools that
 * destroy workspace entities.
 */
export function extractDeletedResourcesFromToolResult(
  toolName: string,
  params: Record<string, unknown> | undefined,
  output: unknown
): ChatResource[] {
  const resourceType = DELETE_CAPABLE_TOOL_RESOURCE_TYPE[toolName]
  if (!resourceType) return []

  const result = toRecord(output)
  const data = toRecord(result.data)
  const args = toRecord(params?.args)
  const operation = (args.operation ?? params?.operation) as string | undefined

  switch (toolName) {
    case PrepareFileEdit.id: {
      if (operation !== 'delete') return []
      const target = getWorkspaceFileTarget(params)
      const fileId = (data.id as string) ?? (target.fileId as string) ?? (args.fileId as string)
      if (fileId) {
        return [{ type: resourceType, id: fileId, title: (data.name as string) || 'File' }]
      }
      return []
    }

    default:
      return []
  }
}
