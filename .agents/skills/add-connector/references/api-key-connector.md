# API key connector example

For a service that uses API key / Bearer token auth instead of OAuth.

The split is identical — `auth` lives in `meta.ts`, runtime functions in `{service}.ts`.

```typescript
// meta.ts
export const {service}ConnectorMeta: ConnectorMeta = {
  id: '{service}',
  name: '{Service}',
  description: 'Sync documents from {Service} into your knowledge base',
  version: '1.0.0',
  icon: {Service}Icon,

  auth: {
    mode: 'apiKey',
    label: 'API Key',                       // Shown above the input field
    placeholder: 'Enter your {Service} API key',  // Input placeholder
    // Where the key is sent: 'fixed' for the vendor's own service. When a setting names the server,
    // derive it, so an edit cannot send the saved key elsewhere:
    // ({ baseUrl }) => configuredOrigin(baseUrl, 'api.{service}.com'), or configuredBaseUrl when
    // the request keeps a path from the setting and installs can share a host.
    keyDestination: 'fixed',
  },

  configFields: [ /* ... */ ],
}

// {service}.ts
export const {service}Connector: ConnectorConfig = {
  ...{service}ConnectorMeta,
  listDocuments: async (accessToken, sourceConfig, cursor) => { /* ... */ },
  getDocument: async (accessToken, sourceConfig, externalId) => { /* ... */ },
  validateConfig: async (accessToken, sourceConfig) => { /* ... */ },
}
```
