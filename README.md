# Vomate · 网页录屏

使用 Electron + React + TypeScript + shadcn/ui + Tailwind CSS 4 + Radix UI + Lucide Icons，录制指定网址的网页画面。

## 使用

```bash
npm install
npm run dev
```

在 Electron 窗口中：

1. 输入 `http://` 或 `https://` 地址，点击「加载网页」。省略协议时默认 HTTPS。
   默认横屏地址为 `http://192.168.2.102:51730/?mode=course`，竖屏地址为 `http://192.168.2.102:51730/?mode=portrait`；切换画幅时使用对应地址，各画幅可分别修改地址。
2. 选择横屏 **16:9（2560×1440）** 或竖屏 **9:16（1440×2560）**。切换画幅会按新视口重新加载网页。
3. 点击「开始录制」，可以暂停、继续。
4. 点击「停止」，在系统保存对话框中选择位置。

网页加载后，点击预览区右上角「全屏预览」可以等比例放大画面；按 Esc 或点击「退出全屏」返回。横屏和竖屏都支持，全屏查看时录制和虚拟摄像头输出继续使用原有分辨率。

## 录制与恢复

- 修改地址后，先加载新页面或还原地址。预览上方显示实际页面地址。页内再次导航会使旧预览失效。
- 「设置 → 画质与快捷键」中可选标准 1080p30、高清 1080p60、超清 1440p60 或自定义 4–24 Mbps。默认保留超清 8 Mbps。F6 开始、F7 暂停或继续、F8 停止。输入框和设置面板内不触发录制快捷键。可在通用设置中启用最小化到托盘。
- 「设置 → 声音」支持试音和双声道电平。选定的音源不可用时，重新检测、换设备或手动选择无声录制。持续低电平仅提醒，设备断开时停录并提示保存。
- 录制前和录制中检查恢复盘，保留 256 MiB。停止后由用户选择最终保存位置，先写入目标目录内的独立文件并核对大小，成功才替换目标。另存失败可再次保存。
- 写入中断或应用重启后，在左侧「待恢复录像」导出已确认的完整分段。片段可能缺少容器结尾，导出后请先确认可播放。损坏录像的源文件会保留到用户明确丢弃。手动移动录像后，用「重新定位文件」恢复历史记录的关联。

## 工作台联动

1. 在 Mac 播吧工作台打开「设置 → 接收端」，点击「开始配对」。确认两个设备位于同一局域网。
2. 在桌面端展开「工作台联动」，使用工作台显示的 IP 和临时配对端口。核对两端 8 位验证码一致，再由双方确认。查看状态需先配对，录制、摄像头和横竖屏跟随分别授权。控制器使用加密会话，依赖 Mac 系统的 LibreSSL。
3. 远程停止后在接收端选择保存位置。使用电脑声音时需在接收端本地发起录制。断线期间本地任务继续，短时重连后按最新状态操作。退出、超时或撤销权限后重新配对。

## 自动发现 Mac 工作台

Electron 启动后会在每个局域网 IPv4 网卡上查找工作台，避免 VMware、VPN 等网卡影响发现请求。同时验证上次成功连接的地址和内置地址 `192.168.2.102:51730`；即使暂时收不到 mDNS 公告，已知地址也能通过 HTTP 身份接口确认连接。所有地址验证成功才填入：

- 横屏：`http://发现的IP:端口/?mode=course`
- 竖屏：`http://发现的IP:端口/?mode=portrait`

网页地址卡片显示发现状态与已验证地址，可点击「重新发现」。每个画幅手动输入的地址会保留；点击「使用发现地址」可让当前画幅重新使用自动地址。默认只填入地址。可在「设置 → 通用」启用自动加载，手动地址优先，加载本身不会触发录制。录制、未保存或虚拟摄像头输出期间，新地址会等待设置解锁后填入，正在采集的网页不会重新加载。

后台每 5 秒检查连接并重试，单次身份请求最多等待 1.5 秒，不扫描整个网段。上次验证成功的地址保存在应用用户数据目录的 `workbench.json`，下次启动时仍会重新验证；睡眠唤醒和本机网卡地址变化后重新建立发现连接。

Mac 工作台需要实现以下协议（Windows 端不会替 Mac 发布服务）。HTTP 身份接口可验证已知地址；IP 或端口变化后的自动发现依赖 mDNS 公告：

| 项目          | 值                                                             |
| ------------- | -------------------------------------------------------------- |
| mDNS 服务类型 | `vomate-web`                                                   |
| 服务协议      | `tcp`，即 `_vomate-web._tcp.local`                             |
| 服务端口      | 实际 HTTP 端口，通常为 `51730`                                 |
| TXT 记录      | `{ app: "vomate-workbench", version: "1" }`                    |
| HTTP 身份接口 | `GET /.well-known/vomate-workbench`                            |
| 身份响应      | HTTP 200，JSON `{ "app": "vomate-workbench", "version": "1" }` |

HTTP 服务须监听可通过局域网访问的地址。Mac 打包的本地网络用途说明与 Bonjour 类型应包含 `_vomate-web._tcp`。该协议不包含认证信息，现有登录方式仍由工作台页面处理。

联调时先打开 Mac 工作台，再启动本应用，确认「已连接 Mac 工作台」和 IP、端口，然后点击「加载网页」。依次验证横屏与竖屏；Mac 服务停止时应显示断线重试，服务恢复或地址变化后应重新找到。检查发现期间正在进行的录制与摄像头输出持续正常。

`tests/discovery.spec.ts` 使用真实 mDNS 模拟发布端和 HTTP 身份接口验证发现、错误身份拒绝、断线恢复及新端口，并验证没有 mDNS 公告时的已知地址回退；Electron 集成验证地址填入、手动编辑保护与录制/摄像头期间暂缓更新。跨电脑 Mac/Windows 联调须在实际两台设备上另外完成。

新版工作台可向请求扩展能力的客户端提供控制端口与纯净输出版本。接收端对匹配的 Live 页面设置 `output=clean`，隐藏操作控件和连接标识。网页的只读状态由离屏窗口转发，独立于控制连接。普通页面和旧版本无法上报时显示未知。发现工作台不会自动授予控制权限。

## 虚拟摄像头 / 直播伴侣

Windows 64 位系统安装并注册 [OBS Studio 虚拟摄像头驱动](https://obsproject.com/kb/virtual-camera-guide) 后：

1. 加载网页并选择画幅，点击「启动虚拟摄像头」。
2. 在直播伴侣添加摄像头来源，选择 **OBS Virtual Camera**。
3. 用完点击「停止虚拟摄像头」。关闭应用也会停止输出。

先启动输出，再添加摄像头来源，让直播伴侣取得当前画幅。切换画幅后重新选择摄像头；如果接收软件缓存了旧分辨率，需要重启接收软件再选择设备。

应用直接发送网页像素到 OBS 驱动，不需要打开 OBS 主窗口。录制与虚拟摄像头分别控制，可以同时使用；暂停本地录制不会暂停摄像头画面。输出保持所选 1440P 画幅、60 FPS，不含控制面板和音轨。输出期间先停止摄像头，才能切换地址或画幅。

OBS 内置摄像头只有一个输出实例；若其他程序正在输出该摄像头，界面会提示先停止其他输出。缺少驱动时界面提供下载入口与重新检测。Windows 构建需要 Visual Studio Build Tools 的「使用 C++ 的桌面开发」组件及 Windows 10/11 SDK，构建脚本自动定位 MSVC x64 编译器。辅助程序使用静态 C++ 运行库并随应用打包，用户运行时不需要安装编译器、Python、FFmpeg 或 Node 原生扩展。其他系统仍支持原有录制功能。

Windows 网页使用 Electron 的 NV12 GPU 共享纹理，在 GPU 上完成颜色转换。`electron/virtual-camera.ts` 每帧只向辅助进程发送 16 字节的句柄描述，保留纹理直到收到处理完成确认；等待确认时只额外保留最新候选帧，收到确认后马上发送候选并释放旧纹理。GPU 回读和定时发布通过双缓冲交换已完成帧。运行期间若有帧等待确认超过 2 秒，辅助进程会自动重启一次。启动时重新启动共享纹理采集器，确保静态网页也能取得第一帧。底部操作栏显示「GPU 加速」和实际使用的显卡名称。

`native/VirtualCameraHost.cpp` 使用硬件 Direct3D 11 打开共享纹理、同步并读回 NV12，再写入 [OBS 的 Windows 共享内存队列协议](https://github.com/obsproject/obs-studio/blob/master/plugins/win-dshow/shared-memory-queue.c)。CPU 不再逐像素转换颜色，也不再通过管道传送整帧 BGRA；OBS 驱动需要的 NV12 内存复制仍保留。辅助进程以 60 FPS 持续发送最近画面，静态网页也能保持摄像头输出；多显卡机器会匹配纹理所属的硬件适配器。

`tests/gpu-camera.spec.ts` 使用独立共享内存队列验证横竖屏 GPU 输出、蓝红画面更新及静态 60 FPS，不占用直播摄像头。原有 Electron 集成测试继续验证真实 OBS 摄像头接收、同时录制和无声 MP4 回放。

录制画面来自网页视口。控制面板、边框和 REC 标记只显示在应用界面。网页会自动播放动画和视频，应用不会点击或滚动网页。预览按比例缩小，预览保持 1440p，录像可选 1080p 或 1440p，目标帧率 30 或 60 FPS。

默认录制无声视频。在「设置 → 声音」中，可选择录制电脑声音或指定麦克风、声卡等输入设备。选择「识别设备」时，系统可能会请求麦克风权限。声道可选原声道、单声道、立体声、左声道或右声道。选择左或右声道时，输出所选声道的单声道音轨。

Windows 和 macOS 14.2 及以上版本支持录制电脑正在播放的声音。macOS 需要在「系统设置 → 隐私与安全性」允许系统音频录制，开发版的权限可能归属于启动应用的终端或 IDE。网页预览保持静音。

优先使用 Chromium 的原生 H.264 MP4 编码，不需要 FFmpeg。若运行环境不支持 MP4，则使用 WebM，界面和保存扩展名随实际编码格式变化。取消保存会保留暂存视频，可以「再次保存」或「丢弃本次录制」。录制中和未保存时不能切换地址或画幅，关闭窗口前需要保存或丢弃。

只预览 React 界面：`npm run dev:web`。浏览器预览不提供网页录制，需要 Electron 原生采集能力。

## 诊断和测试

桌面端可导出最多 600 次采样，包括进程资源、相机输入、有效更新与发布计数，以及分段和写入耗时。界面速率为最近约 5 秒的统计。静止网页可以重复发布同一帧。纹理替换率只代表摄像头队列，需对照 [编号样片验收步骤](docs/recording-frames.md) 测量实际录像缺帧。

开发任务和验收条件见 [优化开发方案](docs/development-plan.md)。桌面端测试使用独立用户目录。建议先执行 `npm run lint`、`npm test` 和 `node --test scripts/recording-frames.test.mjs`。双窗口联调先构建两个项目，在相邻的 `ai-boba/vo-mate-clear` 运行 `npm run test:receiver-window`。Windows 端需要额外检查驱动、GPU 回读和实际接收软件。

## 命令

| 命令                 | 用途                                                               |
| -------------------- | ------------------------------------------------------------------ |
| `npm run dev`        | 启动 Electron，支持 React 热更新与主进程重启                       |
| `npm run dev:web`    | 仅预览界面                                                         |
| `npm run typecheck`  | 检查 TypeScript 类型                                               |
| `npm run lint`       | ESLint 检查                                                        |
| `npm run format`     | Prettier 格式化                                                    |
| `npm run build`      | 构建到 `out/`                                                      |
| `npm start`          | 启动已构建的应用                                                   |
| `npm test`           | 构建并验证网页采集、MP4 回放、横竖屏、音轨、暂停和保存重试         |
| `npm run package`    | 生成免安装应用目录到 `release/`                                    |
| `npm run dist:win`   | 生成 Windows NSIS 安装包                                           |
| `npm run dist:mac`   | 生成 macOS DMG                                                     |
| `npm run dist:linux` | 生成 Linux AppImage                                                |

在对应系统上生成安装包。安装包使用播吧 Logo，正式发布的签名可在 `electron-builder.yml` 配置。

## 核心文件

```text
electron/main.ts                 # 控制窗口、可信 IPC、指定网页捕获权限
electron/recorder.ts             # 隔离网页、完整视口、分段写盘、系统保存对话框
electron/preload.ts              # contextBridge，只暴露明确的方法
electron/workbench-discovery.ts  # mDNS 发现、HTTP 验证、重试与地址缓存
shared/workbench.ts              # 工作台发现协议与两种画幅的地址
shared/types.ts                 # 画幅、录制类型与 IPC 通道
shared/url.ts                   # HTTP/HTTPS 地址校验
src/App.tsx                     # 录制工作台
src/hooks/use-web-recorder.ts    # MediaStream、MediaRecorder 与录制状态
src/components/ui/              # shadcn/ui 官方组件源码，基于 Radix
src/components/theme-provider.tsx # 明暗主题与偏好保存
src/styles/globals.css          # Tailwind CSS 4、主题、预览画幅
tests/electron.spec.ts          # Electron 集成测试，使用本地动画网页
```

网页通过隔离会话中的离屏窗口加载，没有 preload、Node.js 或本地文件访问桥接；网页申请设备权限、弹窗和自动下载均被拒绝。控制窗口使用 `getDisplayMedia`，主进程固定返回该网页的 `WebFrameMain`，不需要选择整屏或窗口。Windows 的屏幕大小限制通过较小的原生窗口、反向缩放和离屏像素比例处理，保持真实 1440P 视口与视频尺寸。

录像分段写入用户数据目录下的 `recording-recovery`。首段、后续每约 5 秒和正常结束时保存恢复信息。自定义保存目录只决定另存对话框的默认位置。历史记录保存在 `recordings.json`，可回放、定位或从列表移除。

## 扩展组件与 API

```bash
npx shadcn@latest add select tooltip dropdown-menu
```

UI 组件属于项目，可直接修改。别名 `@/` 指向 `src/`。新增桌面 API 时，在 `shared/types.ts` 定义类型和通道，在 `electron/main.ts` 校验来源与参数，再由 `electron/preload.ts` 暴露给 React。

## Electron 下载

如果网络无法下载 Electron，可在 PowerShell 为本次安装指定镜像：

```powershell
$env:ELECTRON_MIRROR = 'https://npmmirror.com/mirrors/electron/'
npm install --registry=https://registry.npmmirror.com
```
