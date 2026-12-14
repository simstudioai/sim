# In-process Operation Tools

Template for a tool that uses `InternalToolConfig` (see Choose the execution boundary first in `../SKILL.md`).

```typescript
import type { InternalToolConfig } from '@/tools/types'

export const {serviceName}{Action}Tool: InternalToolConfig<
  {ServiceName}{Action}Params,
  {ServiceName}{Action}Response
> = {
  id: '{service}_{action}',
  name: '{Service} {Action}',
  description: 'Brief description',
  version: '1.0.0',
  effect: 'write', // `read` only once you have verified the operation changes nothing outside Sim
  params: {
    // Same canonical metadata as an external tool.
  },
  operation: {
    input: (params) => ({
      // Map resolved tool params into the typed semantic operation input.
    }),
  },
  outputs: {
    // Define each output field.
  },
}
```

The registered handler accepts `InternalToolOperationCall`, validates `request.input`, uses only
trusted `request.context` for authority, forwards `request.signal`, and returns the same bounded
`Response` contract expected by the tool executor. An operation that produces files instead returns
an `InternalToolFileResult` and is typed `InternalToolOperationHandler<InternalToolOperationResult>`
(`apps/sim/lib/internal/tool-operations/types.ts`; see `references/file-outputs.md`). It has no URL,
method, request headers, fetch fallback, or caller-controlled `_context` authority.
