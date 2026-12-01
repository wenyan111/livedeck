/**
 * 虚拟声卡下载目录。
 *
 * 为什么要有这个：软件能「往某块声卡播」，但声音怎么进直播间取决于用户机器上有没有
 * 虚拟声卡。以前只在帮助文案里写「去装 BlackHole / VB-CABLE」，等于把最麻烦的一步
 * 留给用户自己找官网（VB-Audio 的下载页还是捐赠页，很多人卡在这）。
 *
 * 直链与体积都是 2026-11-30 实测过的（Content-Length 原值），链接哪天失效时
 * 界面还有「打开官网」兜底，所以这里可以放心写死。
 */
export type VirtualAudioDriverId = 'blackhole' | 'vb-cable' | 'voicemeeter'

export interface VirtualAudioDriver {
  id: VirtualAudioDriverId
  name: string
  /** 只给这个平台显示对应卡片 */
  platform: 'darwin' | 'win32'
  /** 下载直链（官方） */
  url: string
  /** 存到「下载」目录时用的文件名 */
  filename: string
  /** 官方体积（字节）。服务器不给 Content-Length 时用它算进度，也用来判断「下过了」 */
  bytes: number
  /** 官网首页，直链失效时兜底 */
  homepage: string
  license: string
  /** 卡片上的一句话说明 */
  summary: string
  /** 装完之后的落地提示，各平台不一样 */
  afterInstall: string
  /** 主推（不装就没法送声音）；其余是可选增强 */
  required: boolean
}

export const VIRTUAL_AUDIO_DRIVERS: VirtualAudioDriver[] = [
  {
    id: 'blackhole',
    name: 'BlackHole 2ch',
    platform: 'darwin',
    url: 'https://existential.audio/downloads/BlackHole2ch-0.7.1.pkg',
    filename: 'BlackHole2ch-0.7.1.pkg',
    bytes: 103021,
    homepage: 'https://existential.audio/blackhole/',
    license: '免费开源',
    summary: 'Mac 的虚拟声卡。装完全系统多出一块 BlackHole 2ch，不占地方（约 250KB）。',
    afterInstall: '安装器会自动弹出，按提示输密码装完、重启电脑，再回来点「刷新」。',
    required: true,
  },
  {
    id: 'vb-cable',
    name: 'VB-CABLE',
    platform: 'win32',
    url: 'https://download.vb-audio.com/Download_CABLE/VBCABLE_Driver_Pack46.zip',
    filename: 'VBCABLE_Driver_Pack46.zip',
    bytes: 1324680,
    homepage: 'https://vb-audio.com/Cable/',
    license: '免费 · 自愿捐赠',
    summary:
      'Windows 的虚拟声卡。装完多出 CABLE Input（播报往里写）和 CABLE Output（直播平台当麦克风）。',
    afterInstall:
      '解压后右键 VBCABLE_Setup_x64.exe「以管理员身份运行」→ Install → 重启电脑，再回来点「刷新」。',
    required: true,
  },
  {
    id: 'voicemeeter',
    name: 'VoiceMeeter',
    platform: 'win32',
    url: 'https://download.vb-audio.com/Download_CABLE/VoicemeeterSetup_v1130.zip',
    filename: 'VoicemeeterSetup_v1130.zip',
    bytes: 22631779,
    homepage: 'https://vb-audio.com/Voicemeeter/',
    license: '免费 · 自愿捐赠',
    summary:
      'Windows 的混音台。只有「主播也要说话、要把麦克风和播报混成一路」才需要——它会代替 VB-CABLE 的角色。',
    afterInstall:
      '解压后以管理员身份运行安装程序并重启。装完在 VoiceMeeter 里：麦克风接 Hardware Input 1、A1 选你的扬声器、B1 开着。',
    required: false,
  },
]

/** 当前平台能装的驱动，主推的排前面 */
export function driversForPlatform(platform: string): VirtualAudioDriver[] {
  return VIRTUAL_AUDIO_DRIVERS.filter(driver => driver.platform === platform).sort(
    (a, b) => Number(b.required) - Number(a.required),
  )
}

export function findDriver(id: string): VirtualAudioDriver | undefined {
  return VIRTUAL_AUDIO_DRIVERS.find(driver => driver.id === id)
}
