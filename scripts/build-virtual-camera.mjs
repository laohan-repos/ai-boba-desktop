import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'

if (process.platform === 'win32') {
  const programFiles = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
  const vswhere = join(programFiles, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe')
  if (!existsSync(vswhere))
    throw new Error('Install Visual Studio Build Tools with Desktop development with C++.')
  const compiler = execFileSync(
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
    .split(/\r?\n/)[0]
  if (!compiler || !existsSync(compiler)) throw new Error('The MSVC x64 C++ compiler is required.')
  const vc = resolve(compiler, '../../../..')
  const sdk = join(programFiles, 'Windows Kits', '10')
  const version = readdirSync(join(sdk, 'Include'))
    .filter((name) => /^10\./.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1)
  if (!version) throw new Error('The Windows 10/11 SDK is required.')
  const destination = resolve('native/bin')
  mkdirSync(destination, { recursive: true })
  const result = spawnSync(
    compiler,
    [
      '/nologo',
      '/O2',
      '/EHsc',
      '/std:c++17',
      '/MT',
      '/DUNICODE',
      '/D_UNICODE',
      '/DNOMINMAX',
      `/Fe:${join(destination, 'vomate-camera.exe')}`,
      `/Fo:${join(destination, 'vomate-camera.obj')}`,
      resolve('native/VirtualCameraHost.cpp'),
      '/link',
      'd3d11.lib',
      'dxgi.lib',
      'advapi32.lib',
    ],
    {
      stdio: 'inherit',
      windowsHide: true,
      env: {
        ...process.env,
        INCLUDE: [
          join(vc, 'include'),
          ...['ucrt', 'um', 'shared', 'winrt'].map((name) => join(sdk, 'Include', version, name)),
        ].join(';'),
        LIB: [
          join(vc, 'lib', 'x64'),
          ...['ucrt', 'um'].map((name) => join(sdk, 'Lib', version, name, 'x64')),
        ].join(';'),
      },
    },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
