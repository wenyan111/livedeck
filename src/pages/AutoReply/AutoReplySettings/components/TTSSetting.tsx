import { ExternalLink, Volume2, VolumeX } from 'lucide-react'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { VOLC_VOICES } from 'shared/volcVoices'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useAutoReplyConfig } from '@/hooks/useAutoReplyConfig'
import {
  getTtsState,
  listOutputDevices,
  pauseFor,
  previewSpeech,
  setLiveOutputDevice,
  setLiveVolume,
  subscribeTts,
  type TtsOutputDevice,
  toggleMute,
} from '@/utils/ttsPlayer'
import { VirtualAudioCard } from './VirtualAudioCard'
import { VoiceClonePanel } from './VoiceClonePanel'

const VOICES = [
  { shortName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女' },
  { shortName: 'zh-CN-YunxiNeural', label: '云希 · 男' },
  { shortName: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女' },
  { shortName: 'zh-CN-YunjianNeural', label: '云健 · 男' },
  { shortName: 'zh-CN-liaoning-XiaobeiNeural', label: '晓贝 · 东北女' },
  { shortName: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西女' },
]

/**
 * 音色目录在 shared 里，主进程要按音色推导资源 ID（3.0/2.0 必须配对），
 * 两边共用一份，避免下拉能选到主进程不认识的音色。
 */

/**
 * 「自然」= 不加情绪前缀，配置里存空字符串。
 * 但 Radix Select 不接受空字符串当选项值（会当成"没选中"，框里显示空白），
 * 所以下拉内部用一个哨兵值，保存时再换回 ''。
 */
const NONE_EMOTION = '__none__'

/**
 * 豆包语音控制台的 API Key 管理页。
 * 语音合成的 Key 和方舟（AI 回复）的 Key 是两套东西，用户老拿错，
 * 直接把页面开到他面前比写一段说明有用。
 */
const VOLC_SPEECH_CONSOLE_URL =
  'https://console.volcengine.com/speech/new/setting/apikeys?projectName=default'

const VOLC_EMOTIONS = [
  { value: NONE_EMOTION, label: '自然' },
  { value: '[开心]', label: '开心' },
  { value: '[温柔]', label: '温柔' },
  { value: '[兴奋]', label: '兴奋' },
  { value: '[热情]', label: '热情' },
]

/**
 * 音量滑块：外观照着 macOS 音量条做——两端喇叭图标，中间轨道 + 圆形滑块。
 * 配置里存的仍是 Edge 要的 '+0%' / '-30%' 字符串，滑块显示 0~100，读数直观。
 */
function VolumeSlider({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const percent = Number.parseInt(value, 10)
  const level = Number.isFinite(percent) ? Math.max(0, Math.min(100, 100 + percent)) : 100

  return (
    <div className="flex items-center gap-2.5 rounded-lg bg-secondary/60 px-3 py-2.5">
      <VolumeX className="h-4 w-4 shrink-0 text-muted-foreground" />
      <input
        type="range"
        min={0}
        max={100}
        value={level}
        onChange={event => {
          const next = Number(event.target.value)
          onChange(`${next - 100}%`)
        }}
        aria-label="音量"
        className="volume-range h-2 flex-1 cursor-pointer appearance-none rounded-full"
        style={{
          background:
            `linear-gradient(to right, var(--volume-fill) 0%, var(--volume-fill) ${level}%, ` +
            `var(--volume-track) ${level}%, var(--volume-track) 100%)`,
        }}
      />
      <Volume2 className="h-4 w-4 shrink-0 text-muted-foreground" />
    </div>
  )
}

const STATUS_LABEL: Record<string, string> = {
  idle: '空闲',
  speaking: '播报中',
  muted: '已静音',
  paused: '已暂停',
  error: '出错',
}

/** 下拉里「系统默认」这一项的取值（Radix Select 不允许空字符串当 value） */
const DEFAULT_DEVICE = '__system_default__'

type HelpKey = 'speaker' | 'partner' | 'obs'

/**
 * 各直播间接法不一样，光给个设备下拉别人不会配。
 * 这里把「声音怎么进直播间」的三条常见路径写进界面，免得每次都来问。
 */
const HELP_TABS: { key: HelpKey; label: string; steps: string[] }[] = [
  {
    key: 'speaker',
    label: '外放 / 手机直播',
    steps: [
      '播报输出保持「系统默认（跟着电脑走）」。',
      '声音从扬声器外放，手机或摄像头的麦克风会把它收进直播。',
      '外放时别再戴耳麦同时开麦，会重复收音；音量别拉太满，避免破音。',
    ],
  },
  {
    key: 'partner',
    label: '直播平台',
    steps: [
      '装虚拟声卡：Mac 用 BlackHole 2ch；Windows 装 VB-CABLE，播报输出要选 CABLE Input（CABLE Output 才是给推流软件当麦克风的那一头，别选反）。',
      '播报输出选这块虚拟声卡；直播平台里的麦克风也选同一块——抖音 / 快手 / 小红书 / 淘宝机制都一样，都是从系统设备里挑麦克风。',
      '主播也要说话：Mac 在「音频 MIDI 设置」把麦克风 + 虚拟声卡建成「聚合设备」，直播平台的麦克风改选它（采样率统一 48kHz，虚拟声卡那行勾「漂移校正」）；Windows 装 VoiceMeeter，把麦克风和 CABLE 混成一路，直播平台麦克风选 VoiceMeeter。',
      '直播平台里找不到麦克风选项时：把系统默认输入改成同一块设备，它会跟着系统走。',
    ],
  },
  {
    key: 'obs',
    label: 'OBS',
    steps: [
      '播报输出选虚拟声卡（BlackHole / VB-CABLE）。',
      'OBS 里加「音频输入采集」选同一块，再单独加一路你的麦克风。',
      '两路在 OBS 混音台各自可调，TTS 那路压低一点，别盖过人声。',
    ],
  },
]

export function TTSSetting() {
  const { config, updateTTSConfig } = useAutoReplyConfig()
  const { tts } = config.comment
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState('')
  const [shortcutWarning, setShortcutWarning] = useState('')

  const ttsState = useSyncExternalStore(subscribeTts, getTtsState)
  const status = STATUS_LABEL[ttsState.status] ?? ttsState.status

  const [devices, setDevices] = useState<TtsOutputDevice[]>([])
  const [scanning, setScanning] = useState(false)
  const [helpTab, setHelpTab] = useState<HelpKey | null>(null)

  const refreshDevices = useCallback(async () => {
    setScanning(true)
    try {
      setDevices(await listOutputDevices())
    } finally {
      setScanning(false)
    }
  }, [])

  useEffect(() => {
    void refreshDevices()
  }, [refreshDevices])

  const selectedDevice = devices.find(d => d.id === tts.outputDeviceId)
  /** 存了设备但本机列表里没有：换机器、拔了声卡、重装驱动都会这样 */
  const deviceMissing = Boolean(tts.outputDeviceId) && devices.length > 0 && !selectedDevice
  const hasVirtualDevice = devices.some(d => d.kind === 'virtual' || d.kind === 'multi')

  const handleDeviceChange = (value: string) => {
    const id = value === DEFAULT_DEVICE ? '' : value
    const label = devices.find(d => d.id === id)?.label ?? ''
    // 和音量一样：前者管「此刻正在播的」，后者管「以后的」
    setLiveOutputDevice(id, label)
    updateTTSConfig({ outputDeviceId: id, outputDeviceLabel: label })
  }

  useEffect(() => {
    window.ipcRenderer
      .invoke(IPC_CHANNELS.tasks.tts.registerShortcuts)
      .then(ok => {
        if (!ok) setShortcutWarning('部分快捷键被其他软件占用，请换个组合')
      })
      .catch(() => setShortcutWarning('快捷键注册失败'))
  }, [])

  useEffect(() => {
    return window.ipcRenderer.on(IPC_CHANNELS.tasks.tts.shortcutTriggered, action => {
      if (action === 'toggleMute') toggleMute()
      else if (action === 'pause30') pauseFor(30)
    })
  }, [])

  const handlePreview = async () => {
    setTesting(true)
    setError('')
    try {
      await previewSpeech({
        text: tts.previewText,
        voice: tts.voice,
        rate: tts.rate,
        volume: tts.volume,
        engine: tts.engine,
        apiKey: tts.volcApiKey,
        volcVoice: tts.volcVoice,
        emotion: tts.volcEmotion,
        deviceId: tts.outputDeviceId,
        deviceLabel: tts.outputDeviceLabel,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="flex flex-col space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex flex-col space-y-1">
          <Label>回复语音播报</Label>
          <span className="text-xs text-muted-foreground">
            回复发送成功后，用语音把回复内容念出来
          </span>
        </div>
        <Switch checked={tts.enable} onCheckedChange={enable => updateTTSConfig({ enable })} />
      </div>

      {tts.enable && (
        <div className="flex flex-col space-y-4 rounded-md border p-4">
          <div className="w-80 space-y-2">
            <Label>语音引擎</Label>
            <Select
              value={tts.engine ?? 'edge'}
              onValueChange={engine => updateTTSConfig({ engine: engine as 'edge' | 'volc' })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="volc">豆包语音 3.0 · 真人感（需 API Key）</SelectItem>
                <SelectItem value="edge">Edge 免费 · 播音腔（免配置）</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              豆包跟樟鱼智播用的是同一家底座，声音接近真人；失败时自动回退 Edge。
            </p>
          </div>

          {tts.engine === 'volc' ? (
            <>
              <div className="w-80 space-y-2">
                <div className="flex items-center justify-between">
                  <Label>语音 API Key</Label>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs text-muted-foreground"
                    onClick={() =>
                      void window.ipcRenderer.invoke(
                        IPC_CHANNELS.app.openExternal,
                        VOLC_SPEECH_CONSOLE_URL,
                      )
                    }
                  >
                    <ExternalLink className="mr-1 h-3 w-3" />
                    去语音控制台
                  </Button>
                </div>
                <Input
                  type="password"
                  value={tts.volcApiKey}
                  onChange={event => updateTTSConfig({ volcApiKey: event.target.value })}
                  placeholder="火山引擎【语音控制台】的 API Key"
                />
                <p className="text-xs text-destructive">
                  要用「语音控制台」的 Key（页面左上角项目选 Default），不是 AI 回复用的方舟 ark-
                  Key。
                </p>
                <p className="text-xs text-muted-foreground">
                  Key 对了仍报错，多半是还没开通模型：控制台左侧「开通管理」里把「语音合成大模型
                  3.0」开通。
                </p>
              </div>
              <div className="flex flex-wrap gap-3">
                <div className="w-44 space-y-2">
                  <Label>音色</Label>
                  <Select
                    value={tts.volcVoice}
                    onValueChange={volcVoice => updateTTSConfig({ volcVoice })}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {VOLC_VOICES.map(v => (
                        <SelectItem key={v.value} value={v.value}>
                          {v.label}
                        </SelectItem>
                      ))}
                      {(tts.voiceClones ?? []).map(v => (
                        <SelectItem key={v.id} value={v.id}>
                          复刻 · {v.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="w-32 space-y-2">
                  <Label>情绪</Label>
                  <Select
                    value={tts.volcEmotion || NONE_EMOTION}
                    onValueChange={value =>
                      updateTTSConfig({
                        volcEmotion: value === NONE_EMOTION ? '' : value,
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="自然" />
                    </SelectTrigger>
                    <SelectContent>
                      {VOLC_EMOTIONS.map(e => (
                        <SelectItem key={e.value} value={e.value}>
                          {e.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <VoiceClonePanel />
            </>
          ) : (
            <div className="w-40 space-y-2">
              <Label>音色</Label>
              <Select value={tts.voice} onValueChange={voice => updateTTSConfig({ voice })}>
                <SelectTrigger>
                  <SelectValue placeholder="选择音色" />
                </SelectTrigger>
                <SelectContent>
                  {VOICES.map(voice => (
                    <SelectItem key={voice.shortName} value={voice.shortName}>
                      {voice.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-2">
            <Label>试听文案（可编辑，会自动记住）</Label>
            <div className="flex items-center gap-2">
              <Input
                className="flex-1"
                value={tts.previewText ?? ''}
                onChange={event => updateTTSConfig({ previewText: event.target.value })}
                placeholder="输入想试听的话"
              />
              <Button variant="outline" onClick={handlePreview} disabled={testing}>
                {testing ? '生成中…' : '试听'}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              可以直接粘一句真实回复来试，用当前音色和情绪念出来。
            </p>
            {error && <p className="text-xs text-destructive">试听失败：{error}</p>}
          </div>

          <div className="flex gap-3">
            <div className="w-32 space-y-2">
              <Label>语速</Label>
              <Select value={tts.rate} onValueChange={rate => updateTTSConfig({ rate })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="-30%">-30%</SelectItem>
                  <SelectItem value="-15%">-15%</SelectItem>
                  <SelectItem value="+0%">正常</SelectItem>
                  <SelectItem value="+15%">+15%</SelectItem>
                  <SelectItem value="+30%">+30%</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="w-72 space-y-2">
            <div className="flex items-center justify-between">
              <Label>音量</Label>
              <span className="text-xs text-muted-foreground">
                {Number.isFinite(Number.parseInt(tts.volume, 10))
                  ? Math.max(0, Math.min(100, 100 + Number.parseInt(tts.volume, 10)))
                  : 100}
                %
              </span>
            </div>
            <VolumeSlider
              value={tts.volume}
              onChange={volume => {
                // 前者管「此刻正在播的这条」，后者管「以后的」，两个都要
                setLiveVolume(volume)
                updateTTSConfig({ volume })
              }}
            />
            <p className="text-xs text-muted-foreground">播报中拖动也会立刻生效</p>
          </div>

          <div className="w-80 space-y-2">
            <div className="flex items-center justify-between">
              <Label>播报输出（观众听到）</Label>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-xs text-muted-foreground"
                onClick={() => void refreshDevices()}
                disabled={scanning}
              >
                {scanning ? '扫描中…' : '刷新'}
              </Button>
            </div>
            <Select value={tts.outputDeviceId || DEFAULT_DEVICE} onValueChange={handleDeviceChange}>
              <SelectTrigger>
                <SelectValue placeholder="系统默认（跟着电脑走）" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT_DEVICE}>系统默认（跟着电脑走）</SelectItem>
                {devices.map(device => (
                  <SelectItem key={device.id} value={device.id}>
                    {device.kind === 'virtual'
                      ? `${device.label} · 虚拟声卡`
                      : device.kind === 'multi'
                        ? `${device.label} · 同时外放`
                        : device.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {deviceMissing ? (
              <p className="text-xs text-destructive">
                上次选的「{tts.outputDeviceLabel || '未知设备'}」不在这台机器上，已按系统默认播放。
              </p>
            ) : selectedDevice?.kind === 'virtual' ? (
              <p className="text-xs text-muted-foreground">
                本机听不到属正常——声音全给了推流软件，它的麦克风选同一块即可。
              </p>
            ) : selectedDevice?.kind === 'multi' ? (
              <p className="text-xs text-muted-foreground">
                本机能听到，同时也送进虚拟声卡；推流软件的麦克风要选 <b>BlackHole 2ch</b>
                ，不是这块聚合设备。
              </p>
            ) : hasVirtualDevice ? (
              <p className="text-xs text-muted-foreground">
                现在只在本地响。要让观众听到就选虚拟声卡；纯外放场景保持默认即可。
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                现在只在本地响。要让观众听到，先装一块虚拟声卡 ↓
              </p>
            )}
          </div>

          <VirtualAudioCard devices={devices} onRescan={() => void refreshDevices()} />

          <div className="max-w-xl space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">观众怎么听到：</span>
              {HELP_TABS.map(tab => (
                <Button
                  key={tab.key}
                  variant={helpTab === tab.key ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={() => setHelpTab(helpTab === tab.key ? null : tab.key)}
                >
                  {tab.label}
                </Button>
              ))}
            </div>
            {helpTab && (
              <div className="space-y-1 rounded-md bg-secondary/50 p-3">
                {HELP_TABS.find(tab => tab.key === helpTab)?.steps.map((step, index) => (
                  <p key={step} className="text-xs text-muted-foreground">
                    {index + 1}. {step}
                  </p>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-md bg-secondary/50 p-3 space-y-1">
            <p className="text-xs">
              当前状态：<strong>{status}</strong>
              {ttsState.muted && '（静音中）'}
            </p>
            {ttsState.lastMessage && (
              <p className="text-xs text-muted-foreground">
                {new Date(ttsState.lastAt).toLocaleTimeString('zh-CN')} · {ttsState.lastMessage}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <p className="text-xs font-medium">直播中快捷键</p>
            <p className="text-xs text-muted-foreground">
              <code>Alt+Shift+S</code> 一键静音 / 恢复播报（主播要说话时按）
            </p>
            <p className="text-xs text-muted-foreground">
              <code>Alt+Shift+P</code> 暂停 30 秒后自动恢复
            </p>
            <div className="flex gap-2 pt-1">
              <Button variant="outline" size="sm" onClick={() => toggleMute()}>
                {ttsState.muted ? '恢复' : '静音'}
              </Button>
              <Button variant="outline" size="sm" onClick={() => pauseFor(30)}>
                暂停30秒
              </Button>
            </div>
            {shortcutWarning && <p className="text-xs text-destructive">{shortcutWarning}</p>}
          </div>

          {error && <p className="text-xs text-destructive">试听失败：{error}</p>}

          <p className="text-xs text-muted-foreground">
            小提示：推流软件里把麦克风监听关掉，否则 AI 语音会从扬声器再放一遍，形成回声。
          </p>
        </div>
      )}
    </div>
  )
}
