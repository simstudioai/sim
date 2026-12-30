# Wiring Tools into the Block

Update the block definition at `apps/sim/blocks/blocks/{service}.ts` for every new tool.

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
    { label: 'New Action', id: 'service_new_action' },   // the option id is the tool id
  ],
}
```

## 3. Add subBlocks for new tool params

For each new tool, add subBlocks covering all its required user-facing params (and optional ones where useful). Skip `visibility: 'hidden'` params such as `accessToken`: the block's credential subBlock supplies them. Apply `condition` to show them only for the right operation, and mark required params with `required`:

```typescript
// Required param for service_new_action
{
  id: 'someParam',
  title: 'Some Param',
  type: 'short-input',
  placeholder: 'e.g., value',
  condition: { field: 'operation', value: 'service_new_action' },
  required: { field: 'operation', value: 'service_new_action' },
},
// Optional param — put in advanced mode
{
  id: 'optionalParam',
  title: 'Optional Param',
  type: 'short-input',
  condition: { field: 'operation', value: 'service_new_action' },
  mode: 'advanced',
},
```

## 4. Update `tools.config.tool`

Ensure the tool selector returns the correct tool ID for every new operation. With tool ids as the
option ids (step 2), the selector needs no edit:

```typescript
tool: (params) => params.operation,
```

An existing block whose option ids are not tool ids keeps its mapped selector: add the new id there.

## 5. Update `tools.config.params`

Add any type coercions needed for new params (runs at execution time, after variable resolution):

```typescript
params: (params) => {
  const result: Record<string, unknown> = {}
  if (params.limit != null && params.limit !== '') result.limit = Number(params.limit)
  return result
},
```

Name each subBlock after the tool param it fills: `add-block` → "4. Tools".

## 6. Add new outputs

Add any new fields returned by the new tools to the block `outputs`:

```typescript
outputs: {
  // existing outputs...
  newField: { type: 'string', description: 'Description of new field' },
}
```

## 7. Add new inputs

Add the new serialized param IDs to the block `inputs` section: the subBlock `id`, or for a basic/advanced pair its `canonicalParamId` (the serializer deletes the pair's subBlock IDs):

```typescript
inputs: {
  // existing inputs...
  someParam: { type: 'string', description: 'Param description' },
  optionalParam: { type: 'string', description: 'Optional param description' },
}
```
