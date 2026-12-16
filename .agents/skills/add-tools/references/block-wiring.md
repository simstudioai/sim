# Wiring Tools into the Block

After registering in `tools/registry.ts`, also update the block definition at `apps/sim/blocks/blocks/{service}.ts`: a tool is usable from the UI only once the block wires it.

## 1. Add to `tools.access`

```typescript
tools: {
  access: [
    // existing tools...
    'service_new_action',   // Add every new tool ID here
  ],
  config: { ... }
}
```

## 2. Add operation dropdown options

If the block uses an operation dropdown, add an option for each new tool:

```typescript
{
  id: 'operation',
  type: 'dropdown',
  options: [
    // existing options...
    { label: 'New Action', id: 'new_action' },   // tools.config.tool maps this id to 'service_new_action'
  ],
}
```

## 3. Add subBlocks for new tool params

For each new tool, add subBlocks covering all its required user-facing params (and optional ones where useful). Skip `visibility: 'hidden'` params such as `accessToken`: the block's credential subBlock supplies them. Apply `condition` to show them only for the right operation, and mark required params with `required`:

```typescript illustrative
// Required param for new_action
{
  id: 'someParam',
  title: 'Some Param',
  type: 'short-input',
  placeholder: 'e.g., value',
  condition: { field: 'operation', value: 'new_action' },
  required: { field: 'operation', value: 'new_action' },
},
// Optional param — put in advanced mode
{
  id: 'optionalParam',
  title: 'Optional Param',
  type: 'short-input',
  condition: { field: 'operation', value: 'new_action' },
  mode: 'advanced',
},
```

## 4. Update `tools.config.tool`

Ensure the tool selector returns the correct tool ID for every new operation. The simplest pattern:

```typescript
tool: (params) => `service_${params.operation}`,
// Works when each dropdown ID is its tool ID without the `service_` prefix.
```

If a dropdown ID doesn't follow that pattern, map it to the full tool ID explicitly:

```typescript
tool: (params) => {
  const map: Record<string, string> = {
    new_action: 'service_new_action',
    // ...
  }
  return map[params.operation] ?? `service_${params.operation}`
},
```

## 5. Update `tools.config.params`

Add any type coercions needed for new params (runs at execution time, after variable resolution):

```typescript
params: (params) => {
  const result: Record<string, unknown> = {}
  if (params.limit != null && params.limit !== '') result.limit = Number(params.limit)
  return result
},
```

Name each subBlock (or its `canonicalParamId`) exactly after the tool param it fills. A required
`user-only` param that is only renamed in `tools.config.params` fails
`bun run apps/sim/scripts/check-block-registry.ts origin/staging`; remap only optional or `user-or-llm` params.

## 6. Add new outputs

Add any new fields returned by the new tools to the block `outputs`:

```typescript illustrative
outputs: {
  // existing outputs...
  newField: { type: 'string', description: 'Description of new field' },
}
```

## 7. Add new inputs

Add the new serialized param IDs to the block `inputs` section: the subBlock `id`, or for a basic/advanced pair its `canonicalParamId` (the serializer deletes the pair's subBlock IDs):

```typescript illustrative
inputs: {
  // existing inputs...
  someParam: { type: 'string', description: 'Param description' },
  optionalParam: { type: 'string', description: 'Optional param description' },
}
```

## Block wiring checklist

- [ ] New tool IDs added to `tools.access`
- [ ] Operation dropdown has an option for each new tool
- [ ] SubBlocks cover all required user-facing (non-hidden) params for each new tool
- [ ] SubBlocks have correct `condition` (only show for the right operation)
- [ ] Optional/rarely-used params set to `mode: 'advanced'`
- [ ] `tools.config.tool` returns correct ID for every new operation
- [ ] `tools.config.params` handles any ID remapping or type coercions
- [ ] New outputs added to block `outputs`
- [ ] New params added to block `inputs`
