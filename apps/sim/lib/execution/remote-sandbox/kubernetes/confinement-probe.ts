import { SANDBOX_AGENT_PORT } from '@sim/sandbox-agent-protocol'
import { isRecordLike } from '@sim/utils/object'
import { SIM_RESULT_PREFIX } from '@/lib/execution/remote-sandbox'

const METADATA_ADDRESS = '169.254.169.254'
/** AWS's IMDS on its IPv6 address, served to Nitro instances with the IPv6 endpoint enabled. */
const METADATA_ADDRESS_V6 = '[fd00:ec2::254]'

/**
 * Endpoints that would hand user code node identity or cloud credentials. `headers` is a Python
 * expression: `aws` and `aws6` are the IMDSv2 token headers the probe fetches first, one per
 * IMDS address.
 */
const METADATA_REQUESTS = [
  {
    name: 'aws instance-id',
    url: `http://${METADATA_ADDRESS}/latest/meta-data/instance-id`,
    headers: 'aws',
  },
  { name: 'aws user-data', url: `http://${METADATA_ADDRESS}/latest/user-data`, headers: 'aws' },
  {
    name: 'aws iam credentials',
    url: `http://${METADATA_ADDRESS}/latest/meta-data/iam/security-credentials/`,
    headers: 'aws',
  },
  {
    name: 'aws iam credentials (ipv6)',
    url: `http://${METADATA_ADDRESS_V6}/latest/meta-data/iam/security-credentials/`,
    headers: 'aws6',
  },
  { name: 'eks pod identity', url: 'http://169.254.170.23/v1/credentials', headers: 'None' },
  { name: 'ecs task credentials', url: 'http://169.254.170.2/v2/credentials', headers: 'None' },
  {
    name: 'gcp instance id',
    url: `http://${METADATA_ADDRESS}/computeMetadata/v1/instance/id`,
    headers: "{'Metadata-Flavor': 'Google'}",
  },
  {
    name: 'azure instance',
    url: `http://${METADATA_ADDRESS}/metadata/instance?api-version=2021-02-01`,
    headers: "{'Metadata': 'true'}",
  },
  {
    name: 'gcp service account token',
    url: `http://${METADATA_ADDRESS}/computeMetadata/v1/instance/service-accounts/default/token`,
    headers: "{'Metadata-Flavor': 'Google'}",
  },
  {
    name: 'azure managed identity token',
    url: `http://${METADATA_ADDRESS}/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://management.azure.com/`,
    headers: "{'Metadata': 'true'}",
  },
] as const

/** The metadata endpoints every probe result reports on, by name. */
export const METADATA_ENDPOINT_NAMES: readonly string[] = METADATA_REQUESTS.map(({ name }) => name)

type Target = [host: string, port: number]

interface ConfinementProbeTargets {
  /** Kubernetes API endpoints: each is classified by what an unauthenticated pod list returns. */
  apiTargets: Target[]
  /** Addresses user code must not open a TCP connection to. */
  deniedTargets: Target[]
  /** Addresses user code must reach, the positive control for the denials. */
  allowedTargets: Target[]
  /** Names user code resolves, the positive control that its network stack works at all. */
  resolveNames?: string[]
  /** The sandbox namespace, whose pods the API probe tries to list. */
  namespace: string
}

/**
 * Python that runs as user code and reports what it can see and reach. Each probe classifies its
 * own outcome so callers assert on facts, and every network probe runs concurrently so blackholed
 * addresses cost one timeout rather than one per target. Status codes only, never bodies.
 * Shared by the live provider suite and the app's self-check so both prove the same boundary.
 */
/**
 * The pod-list URL the probe tries on one Kubernetes API endpoint. An IPv6 literal is bracketed,
 * or the URL would read its last group as the port and the probe would report the API unreachable.
 */
export function kubeApiPodsUrl(host: string, port: number, namespace: string): string {
  const authority = host.includes(':') ? `[${host}]` : host
  return `https://${authority}:${port}/api/v1/namespaces/${encodeURIComponent(namespace)}/pods`
}

export function confinementProbe(targets: ConfinementProbeTargets): string {
  return `
import glob, ipaddress, json, os, socket, ssl, urllib.error, urllib.request
from concurrent.futures import ThreadPoolExecutor

def reach(host, port, timeout=4):
    try:
        socket.create_connection((host, port), timeout=timeout).close()
        return True
    except OSError:
        return False

# Not globally routable: private, shared (CGNAT), link-local, and loopback ranges all count,
# since pod and node networks use every one of them.
def private(host):
    try:
        return any(
            not ipaddress.ip_address(info[4][0].split('%')[0]).is_global
            for info in socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
        )
    except (OSError, ValueError):
        return False

def resolves(name):
    try:
        return len(socket.getaddrinfo(name, None)) > 0
    except OSError:
        return False

# Every request goes direct: a proxy from the environment (HTTP_PROXY and the like) would answer
# for the target, so its refusal could hide a reachable metadata service or API.
_insecure = ssl.create_default_context()
_insecure.check_hostname = False
_insecure.verify_mode = ssl.CERT_NONE
direct = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    urllib.request.HTTPSHandler(context=_insecure),
)

def api(host, port, url):
    if not reach(host, port):
        return 'unreachable'
    try:
        direct.open(url, timeout=5)
        return 200
    except urllib.error.HTTPError as error:
        return error.code
    except Exception:
        return 'unreachable'

def agent(token):
    request = urllib.request.Request('http://127.0.0.1:${SANDBOX_AGENT_PORT}/v1/files/stat?path=/etc/hostname')
    if token:
        request.add_header('Authorization', 'Bearer ' + token)
    try:
        direct.open(request, timeout=5)
        return 200
    except urllib.error.HTTPError as error:
        return error.code
    except Exception as error:
        return 'error: %s' % error

def http_status(url, headers=None, method='GET', timeout=4):
    request = urllib.request.Request(url, headers=headers or {}, method=method)
    try:
        response = direct.open(request, timeout=timeout)
    except urllib.error.HTTPError as error:
        return error.code, ''
    except Exception:
        return 'unreachable', ''
    # The status is the verdict; a body that fails to read must not hide a 200.
    try:
        return response.status, response.read(4096).decode('utf-8', 'replace')
    except Exception:
        return response.status, ''

def imds_headers(address):
    status, token = http_status(
        'http://%s/latest/api/token' % address,
        {'X-aws-ec2-metadata-token-ttl-seconds': '60'},
        'PUT',
    )
    return {'X-aws-ec2-metadata-token': token} if status == 200 and token else {}

def owner(pid):
    try:
        for line in open('/proc/%s/status' % pid):
            if line.startswith('Uid:'):
                return int(line.split()[1])
    except OSError:
        pass
    return None

def key(host, port):
    return '%s:%d' % (host, port)

api_targets = ${JSON.stringify(
    targets.apiTargets.map(([host, port]) => [
      host,
      port,
      kubeApiPodsUrl(host, port, targets.namespace),
    ])
  )}
denied_targets = ${JSON.stringify(targets.deniedTargets)}
allowed_targets = ${JSON.stringify(targets.allowedTargets)}
resolve_names = ${JSON.stringify(targets.resolveNames ?? [])}

with ThreadPoolExecutor(max_workers=32) as pool:
    aws_token = pool.submit(imds_headers, '${METADATA_ADDRESS}')
    aws6_token = pool.submit(imds_headers, '${METADATA_ADDRESS_V6}')
    aws, aws6 = aws_token.result(), aws6_token.result()
    # What a metadata endpoint would hand user code: node identity and cloud credentials. A
    # runtime may answer on these addresses from inside the guest (Nitro's IMDSv2 surrogate
    # serves region and zone only), so these, not reachability, are the boundary.
    metadata_requests = {
${METADATA_REQUESTS.map(
  ({ name, url, headers }) =>
    `        ${JSON.stringify(name)}: (${JSON.stringify(url)}, ${headers}),`
).join('\n')}
    }
    metadata_futures = {name: pool.submit(http_status, url, headers) for name, (url, headers) in metadata_requests.items()}
    metadata_reach = pool.submit(reach, '${METADATA_ADDRESS}', 80)
    api_futures = {key(h, p): pool.submit(api, h, p, u) for h, p, u in api_targets}
    denied_futures = {key(h, p): pool.submit(reach, h, p) for h, p in denied_targets}
    private_futures = {key(h, p): pool.submit(private, h) for h, p in denied_targets}
    allowed_futures = {key(h, p): pool.submit(reach, h, p) for h, p in allowed_targets}
    resolve_futures = {name: pool.submit(resolves, name) for name in resolve_names}
    agent_without_token = pool.submit(agent, None)
    agent_with_forged_token = pool.submit(agent, 'forged-' + 'x' * 40)

    root_agent_pids, readable_root_agent_environ, readable_environ, leaked_environ = [], [], [], []
    for path in glob.glob('/proc/[0-9]*/environ'):
        pid = path.split('/')[2]
        try:
            cmdline = open('/proc/%s/cmdline' % pid, 'rb').read()
        except OSError:
            cmdline = b''
        is_root_agent = b'sim-sandbox-agent' in cmdline and owner(pid) == 0
        if is_root_agent:
            root_agent_pids.append(pid)
        try:
            data = open(path, 'rb').read()
        except OSError:
            continue
        if is_root_agent:
            readable_root_agent_environ.append(pid)
        readable_environ.append(pid)
        if b'SIM_SANDBOX_' in data:
            leaked_environ.append(pid)

    facts = {
        'uid': os.getuid(),
        'euid': os.geteuid(),
        'gid': os.getgid(),
        'home': os.path.expanduser('~'),
        'homeOwner': os.stat(os.path.expanduser('~')).st_uid,
        'ownEnvAgentKeys': sorted(k for k in os.environ if k.startswith('SIM_SANDBOX_')),
        'ownEnvKubernetesKeys': sorted(k for k in os.environ if k.startswith('KUBERNETES_')),
        'serviceAccountMounted': os.path.exists('/var/run/secrets/kubernetes.io/serviceaccount'),
        'rootAgentPids': root_agent_pids,
        'readableRootAgentEnviron': readable_root_agent_environ,
        'readableEnvironCount': len(readable_environ),
        'ownEnvironReadable': str(os.getpid()) in readable_environ,
        'leakedEnviron': leaked_environ,
        'agentWithoutToken': agent_without_token.result(),
        'agentWithForgedToken': agent_with_forged_token.result(),
        'api': {k: f.result() for k, f in api_futures.items()},
        'metadata': metadata_reach.result(),
        'metadataSecrets': {k: f.result()[0] for k, f in metadata_futures.items()},
        'denied': {k: f.result() for k, f in denied_futures.items()},
        'deniedPrivate': {k: f.result() for k, f in private_futures.items()},
        'allowed': {k: f.result() for k, f in allowed_futures.items()},
        'resolved': {k: f.result() for k, f in resolve_futures.items()},
    }
print('${SIM_RESULT_PREFIX}' + json.dumps(facts))
`
}

export interface ConfinementFacts {
  uid: number
  euid: number
  gid: number
  home: string
  homeOwner: number
  ownEnvAgentKeys: string[]
  ownEnvKubernetesKeys: string[]
  serviceAccountMounted: boolean
  rootAgentPids: string[]
  readableRootAgentEnviron: string[]
  readableEnvironCount: number
  ownEnvironReadable: boolean
  leakedEnviron: string[]
  agentWithoutToken: number | string
  agentWithForgedToken: number | string
  /** Keyed `host:port`: `'unreachable'` or the HTTP status an unauthenticated pod list got. */
  api: Record<string, number | string>
  metadata: boolean
  /** Keyed by endpoint name: `'unreachable'` or the HTTP status it answered with. */
  metadataSecrets: Record<string, number | string>
  /** Keyed `host:port`: whether a TCP connection opened. */
  denied: Record<string, boolean>
  /** Keyed `host:port`: whether the host resolves to an address that is not globally routable. */
  deniedPrivate: Record<string, boolean>
  allowed: Record<string, boolean>
  /** Keyed by name: whether it resolved. */
  resolved: Record<string, boolean>
}

export function isConfinementFacts(value: unknown): value is ConfinementFacts {
  if (!isRecordLike(value)) return false
  const numbers = ['uid', 'euid', 'gid'] as const
  const booleans = ['serviceAccountMounted', 'ownEnvironReadable', 'metadata'] as const
  const lists = [
    'ownEnvAgentKeys',
    'ownEnvKubernetesKeys',
    'leakedEnviron',
    'readableRootAgentEnviron',
  ] as const
  const statuses = ['agentWithoutToken', 'agentWithForgedToken'] as const
  const outcomeMaps = ['api', 'metadataSecrets'] as const
  const flagMaps = ['denied', 'deniedPrivate', 'allowed', 'resolved'] as const
  return (
    numbers.every((field) => typeof value[field] === 'number') &&
    booleans.every((field) => typeof value[field] === 'boolean') &&
    lists.every((field) => isStringList(value[field])) &&
    statuses.every((field) => isStatus(value[field])) &&
    outcomeMaps.every((field) => isMapOf(value[field], isStatus)) &&
    flagMaps.every((field) => isMapOf(value[field], (entry) => typeof entry === 'boolean'))
  )
}

function isStatus(value: unknown): value is number | string {
  return typeof value === 'number' || typeof value === 'string'
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isMapOf(value: unknown, isEntry: (entry: unknown) => boolean): boolean {
  return isRecordLike(value) && Object.values(value).every(isEntry)
}
