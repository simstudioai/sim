import type { BedrockRuntimeClientConfig } from '@aws-sdk/client-bedrock-runtime'
import { fromNodeProviderChain } from '@aws-sdk/credential-providers'
import { Sha256 } from '@smithy/core/checksum'
import { SignatureV4 } from '@smithy/signature-v4'
import type { EvaluationAdapter } from '@/providers/evaluation/execute'
import { openaiDecisionsFormat } from '@/providers/openai/decisions'

const PATH = '/openai/v1/decisions'

/** Kept for the life of the process, so the chain caches and refreshes its credentials. */
let defaultChain: ReturnType<typeof fromNodeProviderChain> | undefined

/**
 * OpenAI decisions on Amazon Bedrock's OpenAI-compatible endpoint, signed with SigV4. `region` must
 * already be validated: it names the host the signed request goes to. No `credentials` means the
 * deployment's default AWS chain, as it does for the AWS SDK's own clients.
 */
export function bedrockDecisionsAdapter(
  region: string,
  credentials: BedrockRuntimeClientConfig['credentials'],
  send: typeof fetch
): EvaluationAdapter {
  const hostname = `bedrock-mantle.${region}.api.aws`
  const signer = new SignatureV4({
    service: 'bedrock-mantle',
    region,
    credentials: credentials ?? (defaultChain ??= fromNodeProviderChain()),
    sha256: Sha256,
  })
  return {
    ...openaiDecisionsFormat,
    vendor: 'Bedrock',
    url: `https://${hostname}${PATH}`,
    headers: async (_apiKey, payload) => {
      const signed = await signer.sign({
        method: 'POST',
        protocol: 'https:',
        hostname,
        path: PATH,
        headers: { host: hostname, 'content-type': 'application/json' },
        body: payload,
      })
      const { host: _host, 'content-type': _contentType, ...headers } = signed.headers
      return headers
    },
    fetch: send,
  }
}
