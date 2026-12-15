import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

if (process.platform === 'win32') {
  // Exercise a real Windows capture graph, without changing the user's device list.
  execFileSync(resolve('native/bin/DirectShowProbe.exe'), [resolve('native/bin/BobaCamera.dll')], {
    stdio: 'inherit',
    timeout: 40_000,
    windowsHide: true,
  })
}
