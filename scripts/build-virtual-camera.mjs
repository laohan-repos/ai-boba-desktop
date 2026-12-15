import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

function toolchain() {
  const programFiles = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const vswhere = join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  // Also support pre-provisioned CI workers with the Windows SDK NuGet packages.
  const compiler =
    process.env.BOBA_CL ||
    (existsSync(vswhere) &&
      execFileSync(
        vswhere,
        [
          '-latest',
          '-products',
          '*',
          '-requires',
          'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
          '-find',
          'VC/Tools/MSVC/*/bin/Hostx64/x64/cl.exe',
        ],
        { encoding: 'utf8', windowsHide: true },
      )
        .trim()
        .split(/\r?\n/)[0])
  if (!compiler || !existsSync(compiler)) throw new Error('The MSVC x64 C++ compiler is required.')
  const vc = resolve(compiler, '../../../..')
  const sdk = join(programFiles, 'Windows Kits', '10')
  const version = process.env.BOBA_SDK_INCLUDE
    ? undefined
    : readdirSync(join(sdk, 'Include'))
        .filter((name) => /^10\./.test(name))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .at(-1)
  const include = process.env.BOBA_SDK_INCLUDE || join(sdk, 'Include', version)
  const lib = process.env.BOBA_SDK_LIB || join(sdk, 'Lib', version)
  return {
    compiler,
    env: {
      ...process.env,
      INCLUDE: [
        join(vc, 'include'),
        ...['ucrt', 'um', 'shared', 'winrt'].map((name) => join(include, name)),
      ].join(';'),
      LIB: [join(vc, 'lib', 'x64'), ...['ucrt', 'um'].map((name) => join(lib, name, 'x64'))].join(
        ';',
      ),
    },
  }
}

if (process.platform === 'win32') {
  const { compiler, env } = toolchain()
  const destination = resolve('native/bin')
  mkdirSync(destination, { recursive: true })
  function build(name, sources, libraries = []) {
    const dll = name.endsWith('.dll')
    execFileSync(
      compiler,
      [
        '/nologo',
        '/O2',
        '/EHsc',
        '/utf-8',
        '/std:c++17',
        '/MT',
        '/DUNICODE',
        '/D_UNICODE',
        '/DNOMINMAX',
        '/guard:cf',
        '/I' + resolve('native'),
        ...(dll ? ['/LD'] : []),
        '/Fe:' + join(destination, name),
        ...sources.map((file) => resolve(file)),
        '/link',
        '/DYNAMICBASE',
        '/NXCOMPAT',
        '/guard:cf',
        'strmiids.lib',
        'ole32.lib',
        'oleaut32.lib',
        'uuid.lib',
        ...libraries,
      ],
      { cwd: destination, stdio: 'inherit', windowsHide: true, env },
    )
  }
  build(
    'BobaCamera.dll',
    ['native/BobaCamera.cpp'],
    ['/Brepro', '/DEF:' + resolve('native/BobaCamera.def')],
  )
  build(
    'vomate-camera.exe',
    ['native/VirtualCameraHost.cpp', 'native/CameraRegistration.cpp'],
    ['advapi32.lib', 'd3d11.lib', 'dxgi.lib'],
  )
  if (process.argv.includes('--probe')) {
    build('DirectShowProbe.exe', ['tests/fixtures/DirectShowProbe.cpp'])
  }
}
