/** Slice 3 of the registry block types through the editing engine (`editing.test-helpers.ts`). */
import { vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')

import { describeRegistrySlice } from '@/lib/workflows/code/corpus/editing.test-helpers'

describeRegistrySlice(2)
