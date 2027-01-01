import { PROVIDER_DEFINITIONS } from '@/providers/models'
import type { ProviderId } from '@/providers/types'

/**
 * One open-weight model that more than one provider serves. Membership is not listed
 * here: a catalog entry joins by naming the model in its `openModel` field in
 * `models.ts`, so a member is always an exact, static model id and can belong to one
 * open model at most.
 */
interface OpenModelDefinition {
  /** Readable model name shown in pickers in place of the host-prefixed ids. */
  name: string
  /** The lab that publishes the weights. */
  lab: string
  /**
   * The lab's own provider. Its member is tagged with the lab name; every other
   * member is tagged `via <host>`.
   */
  labProviderId?: ProviderId
}

/**
 * Open-weight models grouped across hosts in model pickers. Group two catalog entries
 * only when they serve the same weights: a snapshot, a size, or a speed tier of the same
 * family is a different model and stays ungrouped.
 */
export const OPEN_MODELS = {
  'kimi-k3.2-flash': { name: 'Kimi K3.2 Flash', lab: 'Moonshot', labProviderId: 'kimi' },
  'nemotron-3.5-super-vl': {
    name: 'Nemotron 3.5 Super VL',
    lab: 'NVIDIA',
    labProviderId: 'nvidia',
  },
  'inkling-2-small': {
    name: 'Inkling 2 Small',
    lab: 'Thinking Machines',
    labProviderId: 'thinkingmachines',
  },
  'inkling-2-mini': {
    name: 'Inkling 2 Mini',
    lab: 'Thinking Machines',
    labProviderId: 'thinkingmachines',
  },
  'glm-5.4': { name: 'GLM 5.4', lab: 'Z.ai', labProviderId: 'zai' },
  'glm-5.3': { name: 'GLM 5.3', lab: 'Z.ai', labProviderId: 'zai' },
  'glm-5.3-flash': { name: 'GLM 5.3 Flash', lab: 'Z.ai', labProviderId: 'zai' },
  'glm-5.2': { name: 'GLM 5.2', lab: 'Z.ai', labProviderId: 'zai' },
  'glm-5': { name: 'GLM 5', lab: 'Z.ai', labProviderId: 'zai' },
  'kimi-k3.1-pro': { name: 'Kimi K3.1 Pro', lab: 'Moonshot', labProviderId: 'kimi' },
  'kimi-k3': { name: 'Kimi K3', lab: 'Moonshot', labProviderId: 'kimi' },
  'minimax-m4': { name: 'MiniMax M4', lab: 'MiniMax', labProviderId: 'minimax' },
  'minimax-m3.1-flash': { name: 'MiniMax M3.1 Flash', lab: 'MiniMax', labProviderId: 'minimax' },
  'minimax-m3': { name: 'MiniMax M3', lab: 'MiniMax', labProviderId: 'minimax' },
  'deepseek-v4.1-flash-1214': { name: 'DeepSeek V4.1 Flash 1214', lab: 'DeepSeek' },
  'deepseek-v4.1-flash-1017': { name: 'DeepSeek V4.1 Flash 1017', lab: 'DeepSeek' },
  'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash', lab: 'DeepSeek' },
  'muse-spark-open': { name: 'Muse Spark Open', lab: 'Meta' },
  'gpt-oss-120b': { name: 'gpt-oss-120b', lab: 'OpenAI' },
  'gpt-oss-20b': { name: 'gpt-oss-20b', lab: 'OpenAI' },
  'qwen3.8-27b': { name: 'Qwen3.8 27B', lab: 'Qwen', labProviderId: 'alibaba' },
  'nemotron-3-ultra': { name: 'Nemotron 3 Ultra', lab: 'NVIDIA', labProviderId: 'nvidia' },
} as const satisfies Record<string, OpenModelDefinition>

export type OpenModelId = keyof typeof OPEN_MODELS

/** How a picker presents one host's offering of an open model. */
interface OpenModelPresentation {
  /** Readable model name, shared by every host of the model. */
  name: string
  /** The lab name on the lab's own provider, otherwise `via <host>`. */
  host: string
  /** Lab and host names, so a search for either finds the option. */
  searchTerms: readonly string[]
}

interface OpenModelMember {
  openModelId: OpenModelId
  /** Served by the lab's own provider rather than a re-host. */
  onLabProvider: boolean
  presentation: OpenModelPresentation
}

/**
 * Lowercased model id → its open model, built once from the static catalog. Runtime-discovered
 * ids carry no `openModel` field, so they are never members.
 */
const OPEN_MODEL_MEMBERS: ReadonlyMap<string, OpenModelMember> = new Map(
  Object.entries(PROVIDER_DEFINITIONS).flatMap(([providerId, provider]) =>
    provider.models.flatMap((model): [string, OpenModelMember][] => {
      if (!model.openModel) return []
      const openModel: OpenModelDefinition = OPEN_MODELS[model.openModel]
      const isLabProvider = openModel.labProviderId === providerId
      return [
        [
          model.id.toLowerCase(),
          {
            openModelId: model.openModel,
            onLabProvider: isLabProvider,
            presentation: {
              name: openModel.name,
              host: isLabProvider ? openModel.lab : `via ${provider.name}`,
              searchTerms: [...new Set([openModel.lab, provider.name])],
            },
          },
        ],
      ]
    })
  )
)

type PickerOption = string | { id: string }

function idOf(option: PickerOption): string {
  return typeof option === 'string' ? option : option.id
}

function getOpenModelMember(modelId: string): OpenModelMember | undefined {
  return OPEN_MODEL_MEMBERS.get(modelId.toLowerCase())
}

/** Picker presentation for an open-model member, or `null` to show the raw id as before. */
export function getOpenModelPresentation(modelId: string): OpenModelPresentation | null {
  return getOpenModelMember(modelId)?.presentation ?? null
}

/**
 * Reorders picker options so every open model's hosts sit together, at the position of its
 * first host in `options`, with the lab's own provider first. Every other option keeps its
 * place, so the list reads as it did apart from the clustered hosts. Presentation only: the
 * published option order (block catalog, Copilot) is never clustered.
 */
export function clusterOpenModelHosts<T extends PickerOption>(options: readonly T[]): T[] {
  const hostsByModel = new Map<OpenModelId, T[]>()
  for (const option of options) {
    const member = getOpenModelMember(idOf(option))
    if (!member) continue
    const hosts = hostsByModel.get(member.openModelId)
    if (hosts) hosts.push(option)
    else hostsByModel.set(member.openModelId, [option])
  }

  const clustered: T[] = []
  for (const option of options) {
    const member = getOpenModelMember(idOf(option))
    if (!member) {
      clustered.push(option)
      continue
    }
    const hosts = hostsByModel.get(member.openModelId)
    if (!hosts) continue
    hostsByModel.delete(member.openModelId)
    const labHost = hosts.find((host) => getOpenModelMember(idOf(host))?.onLabProvider)
    clustered.push(...(labHost ? [labHost, ...hosts.filter((host) => host !== labHost)] : hosts))
  }
  return clustered
}
