import { createLogger } from '@sim/logger'
import { isLargeArrayManifest } from '@/lib/execution/payloads/large-array-manifest-metadata'
import { assertNoLargeValueRefs, isLargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import { VariableManager } from '@/lib/workflows/variables/manager'
import { isReference, normalizeName, parseReferencePath, REFERENCE } from '@/executor/constants'
import {
  type AsyncPathNavigator,
  navigatePath,
  type ResolutionContext,
  type Resolver,
  splitLeadingBracketPath,
} from '@/executor/variables/resolvers/reference'
import type { VariableType } from '@/stores/variables/types'

const logger = createLogger('WorkflowResolver')

interface WorkflowVariableEntry {
  id?: string
  name?: string
  type?: VariableType
  value?: unknown
}

export class WorkflowResolver implements Resolver {
  constructor(
    private workflowVariables: Record<string, any>,
    private navigatePathAsync?: AsyncPathNavigator
  ) {}

  canResolve(reference: string): boolean {
    if (!isReference(reference)) {
      return false
    }
    const parts = parseReferencePath(reference)
    if (parts.length === 0) {
      return false
    }
    const [type] = parts
    return type === REFERENCE.PREFIX.VARIABLE
  }

  resolve(reference: string, context: ResolutionContext): any {
    const match = this.findVariable(reference, context)
    if (!match) return undefined
    const { variable: v, variableName, pathParts } = match

    const normalizedType = (v.type === 'string' ? 'plain' : v.type) || 'plain'
    const value = this.resolveVariableValue(v.value, normalizedType, variableName)

    if (pathParts.length > 0) {
      return navigatePath(value, pathParts, {
        allowLargeValueRefs: context.allowLargeValueRefs,
        executionContext: context.executionContext,
      })
    }

    if (!context.allowLargeValueRefs) {
      assertNoLargeValueRefs(value)
    }
    return value
  }

  /** The `workflowVariables` key of the variable `reference` reads, if one matches. */
  findVariableId(reference: string, context: ResolutionContext): string | undefined {
    return this.findVariable(reference, context)?.variableId
  }

  /** Matches a variable by normalized name or exact id. */
  private findVariable(
    reference: string,
    context: ResolutionContext
  ):
    | {
        variableId: string
        variable: WorkflowVariableEntry
        variableName: string
        pathParts: string[]
      }
    | undefined {
    const parts = parseReferencePath(reference)
    if (parts.length < 2) {
      logger.warn('Invalid variable reference - missing variable name', { reference })
      return undefined
    }

    const [_, rawVariableName, ...rawPathParts] = parts
    const { property: variableName, pathParts: bracketPathParts } =
      splitLeadingBracketPath(rawVariableName)
    const pathParts = [...bracketPathParts, ...rawPathParts]
    const normalizedRefName = normalizeName(variableName)
    const workflowVars = context.executionContext.workflowVariables || this.workflowVariables

    for (const [variableId, variable] of Object.entries<WorkflowVariableEntry | undefined>(
      workflowVars
    )) {
      if (!variable) continue
      const normalizedVarName = variable.name ? normalizeName(variable.name) : ''
      if (normalizedVarName === normalizedRefName || variable.id === variableName) {
        return { variableId, variable, variableName, pathParts }
      }
    }
    return undefined
  }

  async resolveAsync(reference: string, context: ResolutionContext): Promise<any> {
    const match = this.findVariable(reference, context)
    if (!match) return undefined
    const { variableId, variable: v, variableName, pathParts } = match

    const normalizedType = (v.type === 'string' ? 'plain' : v.type) || 'plain'
    const value = this.resolveVariableValue(v.value, normalizedType, variableName)

    if (pathParts.length > 0) {
      const resolved = this.navigatePathAsync
        ? this.navigatePathAsync(value, pathParts, context)
        : navigatePath(value, pathParts, {
            allowLargeValueRefs: context.allowLargeValueRefs,
            executionContext: context.executionContext,
          })
      return this.importResolvedVariableProvenance(variableId, await resolved, context)
    }

    if (!context.allowLargeValueRefs) {
      assertNoLargeValueRefs(value)
    }
    return this.importResolvedVariableProvenance(variableId, value, context)
  }

  private async importResolvedVariableProvenance(
    variableId: string,
    value: unknown,
    context: ResolutionContext
  ): Promise<unknown> {
    const registry = context.executionContext.resolvedSecretTraceRegistry
    const provenance =
      context.executionContext.workflowVariableResolvedSecretTraceProvenance?.[variableId]
    if (!registry || !provenance) return value

    const imported = await registry.importProvenanceForValueAtInputPath(
      provenance,
      value,
      context.inputPath,
      { trusted: true, origin: 'workflowResolver.inputCrossing' }
    )
    if (imported.matched) context.onResolvedSecretReference?.()
    return value
  }

  private resolveVariableValue(
    value: any,
    normalizedType: VariableType,
    variableName: string
  ): any {
    if (isLargeValueRef(value) || isLargeArrayManifest(value)) {
      return value
    }

    try {
      return VariableManager.resolveForExecution(value, normalizedType)
    } catch (error) {
      logger.warn('Failed to resolve workflow variable, returning raw value', {
        variableName,
        error: (error as Error).message,
      })
      return value
    }
  }
}
