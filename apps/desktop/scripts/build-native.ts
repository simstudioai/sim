import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  nodeIncludeDirectory,
  recordNativeBuild,
  reuseNativeBuild,
} from '@desktop-scripts/native-build-cache'
import { createLogger } from '@sim/logger'

const logger = createLogger('DesktopNativeBuild')
const args = process.argv.slice(2)
if (args.some((argument) => argument !== '--computer-use') || args.length > 1) {
  throw new Error('Usage: bun run scripts/build-native.ts [--computer-use]')
}
if (process.platform === 'win32') {
  // Windows opens local files through Node fs (win32-native-files.ts) and has no Help search, so it
  // needs none of the modules below, only its helper.
  compileWindowsHelper()
  process.exit(0)
}
if (process.platform !== 'darwin' && process.platform !== 'linux') {
  throw new Error('Native desktop modules require macOS or Linux.')
}
const includeDirectory = nodeIncludeDirectory()
const outputDirectory = 'dist/native'
mkdirSync(outputDirectory, { recursive: true })
const modules: { name: string; source: string; frameworks: string[] }[] = [
  { name: 'directory', source: 'native/directory.cc', frameworks: [] },
  ...(process.platform === 'darwin'
    ? [
        {
          name: 'help-search',
          source: 'native/help-search.mm',
          frameworks: ['AppKit', 'Foundation'],
        },
        { name: 'keychain', source: 'native/keychain.mm', frameworks: ['Security', 'Foundation'] },
        {
          name: 'quarantine',
          source: 'native/quarantine.mm',
          frameworks: ['CoreServices', 'Foundation'],
        },
        {
          name: 'audio-use',
          source: 'native/audio-use.mm',
          frameworks: ['CoreAudio', 'Foundation'],
        },
        {
          name: 'meeting-speakers',
          source: 'native/meeting-speakers.mm',
          frameworks: ['AppKit', 'ApplicationServices', 'Foundation'],
        },
        {
          name: 'call-notice',
          source: 'native/call-notice.mm',
          frameworks: ['AppKit', 'ApplicationServices', 'Foundation'],
        },
      ]
    : []),
]
for (const module of modules) {
  const output = join(outputDirectory, `${module.name}.node`)
  const macOS = process.platform === 'darwin'
  const outputs = [{ path: output, executable: true }]
  if (reuseNativeBuild(module.name, outputs)) {
    try {
      if (macOS) {
        execFileSync('xcrun', ['lipo', output, '-verify_arch', 'arm64', 'x86_64'])
      }
      continue
    } catch {
      logger.warn('Rebuilding native module with invalid cached architectures', {
        module: module.name,
      })
    }
  }
  execFileSync(
    macOS ? 'xcrun' : 'c++',
    [
      ...(macOS ? ['clang++'] : []),
      '-std=c++17',
      '-DNAPI_VERSION=8',
      ...(macOS
        ? [
            '-bundle',
            '-undefined',
            'dynamic_lookup',
            '-mmacosx-version-min=12.0',
            '-arch',
            'arm64',
            '-arch',
            'x86_64',
          ]
        : ['-shared', '-fPIC']),
      '-I',
      includeDirectory,
      ...(module.frameworks.length > 0
        ? [
            '-fobjc-arc',
            '-fblocks',
            ...module.frameworks.flatMap((framework) => ['-framework', framework]),
          ]
        : []),
      '-o',
      output,
      module.source,
    ],
    { stdio: 'inherit' }
  )
  recordNativeBuild(module.name, outputs)
  logger.info('Compiled native desktop module', { module: module.name })
}

/**
 * Compiles the helper `src/main/windows-helper.ts` runs, with the C# compiler of the .NET Framework
 * that is part of Windows 10 and 11.
 */
function compileWindowsHelper(): void {
  const compiler = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework64',
    'v4.0.30319',
    'csc.exe'
  )
  mkdirSync(join('dist', 'native'), { recursive: true })
  execFileSync(
    compiler,
    [
      '/nologo',
      '/optimize+',
      '/warnaserror+',
      `/out:${join('dist', 'native', 'SimHelper.exe')}`,
      join('native', 'windows-helper.cs'),
    ],
    { stdio: 'inherit' }
  )
  logger.info('Compiled the Windows helper')
}

/** Bundle the native helper; packaged builds sign it with the desktop distribution identity. */
function compileComputerUse(): void {
  if (process.platform !== 'darwin') return
  const bundle = 'dist/native/Sim Computer Use.app'
  const binaryDirectory = join(bundle, 'Contents', 'MacOS')
  const binary = join(binaryDirectory, 'SimComputerUse')
  const outputs = [
    { path: binary, executable: true },
    { path: join(bundle, 'Contents', 'Info.plist') },
    { path: join(bundle, 'Contents', '_CodeSignature', 'CodeResources') },
  ]
  if (reuseNativeBuild('computer-use', outputs)) {
    try {
      execFileSync('xcrun', ['lipo', binary, '-verify_arch', 'arm64', 'x86_64'])
      execFileSync('codesign', ['--verify', '--strict', bundle])
      assertWeakScreenCaptureKit(binary)
      return
    } catch {
      rmSync(bundle, { recursive: true, force: true })
    }
  }
  rmSync(bundle, { recursive: true, force: true })
  mkdirSync(binaryDirectory, { recursive: true })
  cpSync('native/computer-use/Info.plist', join(bundle, 'Contents', 'Info.plist'))
  const parts: string[] = []
  for (const arch of ['arm64', 'x86_64']) {
    const output = join('dist/native', `computer-use-${arch}`)
    execFileSync(
      'xcrun',
      [
        'swiftc',
        '-parse-as-library',
        '-O',
        '-target',
        `${arch}-apple-macosx14.0`,
        // The macOS 26 screenshot classes do not exist on 14/15; a strong reference stops the helper loading there.
        '-Xlinker',
        '-weak_framework',
        '-Xlinker',
        'ScreenCaptureKit',
        'native/computer-use/ComputerUse.swift',
        'native/computer-use/AgentCursor.swift',
        '-o',
        output,
      ],
      { stdio: 'inherit' }
    )
    parts.push(output)
  }
  execFileSync('xcrun', ['lipo', '-create', ...parts, '-output', binary], { stdio: 'inherit' })
  for (const part of parts) rmSync(part)
  assertWeakScreenCaptureKit(binary)
  execFileSync('codesign', ['--force', '--sign', '-', bundle], { stdio: 'inherit' })
  recordNativeBuild('computer-use', outputs)
  logger.info('Compiled native macOS Computer Use helper')
}

/**
 * The helper targets macOS 14 but uses ScreenCaptureKit classes added later behind `#available`.
 * Runners build on the newest macOS, where a strong reference still loads, so this is the only
 * place a helper that dyld would refuse on older macOS is caught before it ships.
 */
function assertWeakScreenCaptureKit(binary: string) {
  const strong = execFileSync('nm', ['-m', binary], { encoding: 'utf8' })
    .split('\n')
    .filter(
      (line) => line.includes('(undefined) external') && line.includes('(from ScreenCaptureKit)')
    )
  if (strong.length > 0)
    throw new Error(
      `The Computer Use helper links ScreenCaptureKit strongly and would not load on macOS 14/15:\n${strong.join('\n')}`
    )
}

if (args.includes('--computer-use')) compileComputerUse()
