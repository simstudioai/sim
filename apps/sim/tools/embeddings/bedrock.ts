import { createEmbeddingTool } from '@/tools/embeddings/factory'

export const embeddingsBedrockTool = createEmbeddingTool({
  id: 'embeddings_bedrock',
  name: 'AWS Bedrock Embeddings',
  provider: 'bedrock',
  description: 'Generate embeddings with Amazon Titan Text Embeddings V2 on AWS Bedrock',
})
