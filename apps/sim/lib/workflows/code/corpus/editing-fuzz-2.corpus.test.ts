/** Slice 2 of the editing-fidelity fuzz; the harness and its contract are in `editing.test-helpers.ts`. */
import { vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/metadata-outputs')
vi.unmock('@/tools/registry')

import { describeFuzzSlice } from '@/lib/workflows/code/corpus/editing.test-helpers'

describeFuzzSlice(1)
