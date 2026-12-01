/**
 * 语音播报播放器（渲染层）。
 *
 * 音频由主进程合成成 data URL 传回来，这里负责「一条条合成、一条条播完」。
 * 刻意做成模块级单例而不是 hook：自动回复的发送入口是模块级函数，拿不到 hook 实例。
 *
 * 设计原则：播报是锦上添花，任何失败都不能影响自动回复本身。
 * synthesize / play 的异常一律吞掉，只写日志，绝不抛给调用方。
 */

import { IPC_CHANNELS } from 'shared/ipcChannels'
import { useAccounts } from '@/hooks/useAccounts'
import { useAutoReplyConfigStore } from '@/hooks/useAutoReplyConfig'
import { cleanForSpeech } from '@/utils/speechText'

const MAX_QUEUE_DEPTH = 4

interface SpeechItem {
  text: string
  voice?: string
  rate?: string
  volume?: string
  engine?: 'edge' | 'volc'
  apiKey?: string
  volcVoice?: string
  emotion?: string
  /** 观众昵称，用于替换 {用户名} */
  username?: string
  /** 输出设备（'' = 系统默认）。deviceId 换机器会变，所以同时记名称用于找回 */
  outputDeviceId?: string
  outputDeviceLabel?: string
  /** 哪个账号的回复：多账号同时跑时，必须按触发账号取配置，不能用 currentAccountId */
  accountId?: string
}

export type TtsStatus = 'idle' | 'speaking' | 'muted' | 'paused' | 'error'

export interface TtsState {
  status: TtsStatus
  /** 最近一次播报结果，给设置页显示 */
  lastMessage: string
  lastAt: number
  /** 静音（快捷键切换，不写回配置） */
  muted: boolean
  /** 暂停到这个时间戳（毫秒），Date.now() 之后自动恢复 */
  pausedUntil: number
}

const state: TtsState = {
  status: 'idle',
  lastMessage: '',
  lastAt: 0,
  muted: false,
  pausedUntil: 0,
}

const listeners = new Set<() => void>()

// useSyncExternalStore 要求 getSnapshot 返回**稳定引用**：每次 new 一个对象会让 React
// 认为状态一直在变，陷入无限重渲染。所以快照只在 emit（状态真的变了）时重建。
let snapshot: TtsState = { ...state }

function emit(): void {
  snapshot = { ...state }
  for (const listener of listeners) listener()
}

/** 订阅播报状态变化（设置页用）。返回取消订阅函数。 */
export function subscribeTts(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 读取当前播报状态快照（引用稳定） */
export function getTtsState(): TtsState {
  return snapshot
}

function setState(patch: Partial<TtsState>): void {
  Object.assign(state, patch)
  emit()
}

function log(message: string, level: 'info' | 'error' = 'info'): void {
  window.ipcRenderer.invoke(IPC_CHANNELS.app.writeLog, {
    level,
    scope: '语音播报',
    message,
  })
}

function isSilent(): boolean {
  if (state.muted) return true
  return Date.now() < state.pausedUntil
}

// ---------- 音量 / 输出设备 ----------
//
// 音量和输出设备都刻意**不在合成时烘进音频**（Edge 的 prosody volume、豆包的倍速都只在合成阶段生效），
// 全部交给播放器做：element.volume 管音量，element.setSinkId 管送到哪块声卡。
// 这样播报中拖滑块/换设备都立刻生效，也不用为改设置重新合成浪费额度。
// 队列里排着的那几条播放时会重读配置，所以「调完音量/换完设备，后面几条也一起变」。

/** 正在播放的音频。外部（设置页滑块、设备下拉）靠它做实时调整 */
let currentAudio: HTMLAudioElement | null = null
/** 立即掐断当前这条（静音快捷键、停止播报时用） */
let stopCurrentAudio: (() => void) | null = null

/** 最近一次成功应用的输出设备（避免每条播报都写一行日志） */
let lastSinkLabel = ''
/** 已经告警过的设备，失败只报一次，免得每句都刷日志 */
const warnedSinks = new Set<string>()

/** Edge 风格音量字符串（'-30%' / '+0%'）换算成播放器音量 0~1 */
function volumeToGain(volume?: string): number {
  if (!volume) return 1
  const matched = /([+-]?\d+(?:\.\d+)?)/.exec(volume)
  const percent = matched ? Number(matched[1]) : 0
  if (!Number.isFinite(percent)) return 1
  return Math.min(1, Math.max(0, (100 + percent) / 100))
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export type TtsDeviceKind =
  /** 纯虚拟声卡（BlackHole / VB-CABLE）：本机听不到，声音全给了推流软件 */
  | 'virtual'
  /** 多输出设备（扬声器 + 虚拟声卡）：本机能听到，同时也送进虚拟声卡 */
  | 'multi'
  /** 普通物理设备：只在本地响 */
  | 'physical'

export interface TtsOutputDevice {
  id: string
  label: string
  kind: TtsDeviceKind
}

const MULTI_OUTPUT_RE = /多输出|multi-?output|aggregate/i
/**
 * 虚拟声卡识别。macOS 是 BlackHole；Windows 上 VB-CABLE 的真名是
 * `CABLE Input (VB-Audio Virtual Cable)`，VoiceMeeter 是 `VoiceMeeter Input (VB-Audio VoiceMeeter VAIO)`，
 * 都不会命中 `vb-cable` 这个连写，所以要把 `VB-Audio`、`CABLE Input/Output`、`VoiceMeeter` 都列上。
 */
const VIRTUAL_DEVICE_RE =
  /blackhole|vb-?cable|vb-audio|virtual cable|cable (input|output)|voicemeeter|soundflower|loopback|虚拟声卡/i

/** 判断设备类型——顺序不能反：「多输出设备 (扬声器 + BlackHole)」两个正则都命中 */
function deviceKind(label: string): TtsDeviceKind {
  if (MULTI_OUTPUT_RE.test(label)) return 'multi'
  if (VIRTUAL_DEVICE_RE.test(label)) return 'virtual'
  return 'physical'
}

/**
 * 内置扬声器/麦克风的名字会带机型：`MacBook Air扬声器`、`iMac扬声器`、`Mac mini扬声器`……
 * 界面上一律显示「本机扬声器」，换哪台电脑都不会出现具体型号。
 */
const BUILTIN_SPEAKER_RE =
  /^(?:MacBook(?: Pro| Air)?|Mac ?mini|Mac ?Studio|Mac ?Pro|iMac|Macintosh).*扬声器$/i
const BUILTIN_MIC_RE =
  /^(?:MacBook(?: Pro| Air)?|Mac ?mini|Mac ?Studio|Mac ?Pro|iMac|Macintosh).*麦克风$/i

/** 设备名整理成界面用语：去类型后缀、内置设备去掉机型 */
function cleanDeviceLabel(label: string): string {
  const trimmed = label
    .replace(/\s*\((Virtual|Built-?in|Aggregate|USB|Bluetooth)\)\s*$/gi, '')
    .trim()
  if (!trimmed) return '未命名设备'
  if (BUILTIN_SPEAKER_RE.test(trimmed)) return '本机扬声器'
  if (BUILTIN_MIC_RE.test(trimmed)) return '本机麦克风'
  // 多输出设备里那句「(扬声器 + BlackHole)」也统一叫本机扬声器
  return trimmed.replace(/扬声器 \+/, '本机扬声器 +')
}

/**
 * 枚举可用的音频输出设备（系统默认那条不返回）。
 *
 * macOS 上 Electron 实测能拿到完整设备列表（含 BlackHole 这类虚拟声卡），
 * file:// 页面即可，不需要申请麦克风权限。
 */
export async function listOutputDevices(): Promise<TtsOutputDevice[]> {
  try {
    const list = await navigator.mediaDevices.enumerateDevices()
    return list
      .filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default')
      .map(d => ({
        id: d.deviceId,
        label: cleanDeviceLabel(d.label),
        kind: deviceKind(d.label),
      }))
  } catch (error) {
    log(`枚举音频输出设备失败：${describeError(error)}`, 'error')
    return []
  }
}

/**
 * 把某条音频送到指定设备。
 *
 * 三个实测得来的约束：
 * 1. **必须先设 src 再 setSinkId**：空元素上首次调用在 macOS 会报
 *    `NotFoundError: Requested device not found`（所有设备都失败，很容易误判成"不支持"）。
 * 2. deviceId 会因换机器、重装驱动而变，失败后按保存的设备名再找一次。
 * 3. 找不到就用系统默认，绝不能让播报哑掉。
 */
async function applySinkId(
  element: HTMLAudioElement,
  deviceId?: string,
  deviceLabel?: string,
): Promise<void> {
  const wanted = (deviceId ?? '').trim()
  if (!wanted) return

  try {
    await element.setSinkId(wanted)
    if (lastSinkLabel !== wanted) {
      lastSinkLabel = wanted
      log(`播报输出 → ${deviceLabel || wanted.slice(0, 8)}`)
    }
    return
  } catch {
    // id 变了，往下按名字找
  }

  try {
    const devices = await listOutputDevices()
    const matched =
      devices.find(d => d.label === deviceLabel) ??
      (deviceLabel ? devices.find(d => d.label.includes(deviceLabel)) : undefined)
    if (matched) {
      await element.setSinkId(matched.id)
      log(`输出设备 id 变了，按名称找回：${matched.label}`)
      return
    }
  } catch {
    // 枚举失败，走系统默认
  }

  if (!warnedSinks.has(wanted)) {
    warnedSinks.add(wanted)
    log(`输出设备不可用，已回落到系统默认：${deviceLabel || wanted.slice(0, 8)}`, 'error')
  }
}

interface PlayOptions {
  volume?: string
  deviceId?: string
  deviceLabel?: string
}

/** 播一条：等音频真的播完才 resolve，保证不会几条叠在一起 */
function playOnce(dataUrl: string, options: PlayOptions = {}): Promise<void> {
  return new Promise(resolve => {
    const element = new Audio()
    let done = false
    const stop = () => {
      try {
        element.pause()
      } catch {
        // 已经结束/已被回收，忽略
      }
      finish()
    }
    const finish = () => {
      if (done) return
      done = true
      element.onended = null
      element.onerror = null
      element.src = ''
      if (currentAudio === element) currentAudio = null
      if (stopCurrentAudio === stop) stopCurrentAudio = null
      resolve()
    }
    element.volume = volumeToGain(options.volume)
    element.onended = finish
    element.onerror = finish
    currentAudio = element
    stopCurrentAudio = stop
    // 先给 src，再切设备（顺序反了 macOS 上必定 NotFoundError）
    element.src = dataUrl
    void Promise.race([
      applySinkId(element, options.deviceId, options.deviceLabel),
      // setSinkId 万一卡住，不能把整条播报一起卡死
      new Promise<void>(r => setTimeout(r, 500)),
    ]).finally(() => {
      if (done) return
      element.play().catch(finish)
    })
  })
}

/**
 * 播报中实时改音量：直接作用在当前正在播的那条音频上，立即生效。
 * 设置页拖动滑块时同时调用它 + 写配置，前者管「现在」，后者管「以后」。
 */
export function setLiveVolume(volume: string): void {
  if (currentAudio) currentAudio.volume = volumeToGain(volume)
}

/** 播报中实时换输出设备（'' = 回系统默认），当前这条立刻改道 */
export function setLiveOutputDevice(deviceId: string, deviceLabel?: string): void {
  lastSinkLabel = ''
  if (!currentAudio) return
  if (!deviceId.trim()) {
    void currentAudio.setSinkId('').catch(() => undefined)
    return
  }
  void applySinkId(currentAudio, deviceId, deviceLabel)
}

/** 立即掐断当前这条（不等它播完） */
function haltCurrentAudio(): void {
  stopCurrentAudio?.()
}

/** 取「此刻」配置里的音量：排队中的条也能吃到刚拖的新音量 */
function resolveVolume(item: SpeechItem): string | undefined {
  try {
    const ownerId = item.accountId ?? useAccounts.getState().currentAccountId
    const latest =
      useAutoReplyConfigStore.getState().contexts[ownerId]?.config?.comment?.tts?.volume
    return latest ?? item.volume
  } catch {
    return item.volume
  }
}

/** 取「此刻」配置里的输出设备：排队中的条也能跟着刚切的设备走 */
function resolveSink(item: SpeechItem): { deviceId?: string; deviceLabel?: string } {
  try {
    const ownerId = item.accountId ?? useAccounts.getState().currentAccountId
    const latest = useAutoReplyConfigStore.getState().contexts[ownerId]?.config?.comment?.tts
    return {
      deviceId: latest?.outputDeviceId ?? item.outputDeviceId,
      deviceLabel: latest?.outputDeviceLabel ?? item.outputDeviceLabel,
    }
  } catch {
    return { deviceId: item.outputDeviceId, deviceLabel: item.outputDeviceLabel }
  }
}

const queue: SpeechItem[] = []
let running = false

async function drain(): Promise<void> {
  if (running) return
  running = true
  try {
    while (queue.length > 0) {
      // 静音检查放在取队列之前：静音期间不合成、不播放，队列里的条直接丢弃
      if (isSilent()) {
        queue.length = 0
        setState({ status: state.muted ? 'muted' : 'paused' })
        break
      }
      const item = queue.shift()
      if (!item) break
      try {
        // volume 不交给合成（音量在播放器里做），这里只把文本/音色/语速发过去
        const { accountId: _accountId, username: _username, volume: _volume, ...options } = item
        const dataUrl = await window.ipcRenderer.invoke(IPC_CHANNELS.tasks.tts.speak, options)
        // 合成完再检查一次：合成要 1~3 秒，期间主播可能按了静音
        if (isSilent()) break
        setState({
          status: 'speaking',
          lastMessage: `正在播报：${item.text.slice(0, 40)}`,
          lastAt: Date.now(),
        })
        await playOnce(dataUrl, { volume: resolveVolume(item), ...resolveSink(item) })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        log(`播报跳过一条（不影响回复）：${reason}`, 'error')
        setState({ status: 'error', lastMessage: `失败：${reason}`, lastAt: Date.now() })
      }
    }
  } finally {
    if (!isSilent()) setState({ status: 'idle' })
    running = false
  }
}

/**
 * 排入一条语音播报。未开启、静音、队列满、合成失败时静默跳过。
 */
export function speakReply(text: string, accountId?: string, username?: string): void {
  try {
    const content = text.trim()
    if (!content) return

    // 没传 accountId 时才回落当前账号（试听等场景）
    const ownerId = accountId ?? useAccounts.getState().currentAccountId
    const tts = useAutoReplyConfigStore.getState().contexts[ownerId]?.config?.comment?.tts
    if (!tts?.enable) return

    // 清洗成适合朗读的文本（去 {用户名}、表情码、链接、emoji）
    const spoken = cleanForSpeech(content, username)
    if (!spoken) return

    if (queue.length >= MAX_QUEUE_DEPTH) {
      log('播报队列已满，本条跳过')
      return
    }

    queue.push({
      text: spoken,
      voice: tts.voice,
      rate: tts.rate,
      volume: tts.volume,
      engine: tts.engine,
      apiKey: tts.volcApiKey,
      volcVoice: tts.volcVoice,
      emotion: tts.volcEmotion,
      username,
      outputDeviceId: tts.outputDeviceId,
      outputDeviceLabel: tts.outputDeviceLabel,
      accountId: ownerId,
    })
    setState({ lastMessage: `排队中：${spoken.slice(0, 40)}`, lastAt: Date.now() })
    void drain()
  } catch {
    // 播报永远不影响回复主流程
  }
}

/** 设置页试听：不走队列，直接播一次；失败时把错误抛给 UI 提示 */
export async function previewSpeech(options: {
  text: string
  voice?: string
  rate?: string
  volume?: string
  engine?: 'edge' | 'volc'
  apiKey?: string
  volcVoice?: string
  emotion?: string
  /** 试听也走所选输出设备，这样才能验证「观众那条链路」真的通了 */
  deviceId?: string
  deviceLabel?: string
}): Promise<void> {
  // 音量/设备只在播放器里生效，不参与合成（否则试听时改设置听不出即时变化）
  const { volume, deviceId, deviceLabel, ...synthOptions } = options
  const dataUrl = await window.ipcRenderer.invoke(IPC_CHANNELS.tasks.tts.preview, synthOptions)
  await playOnce(dataUrl, { volume, deviceId, deviceLabel })
}

/** 停止当前播报并清空队列（关闭自动回复时调用） */
export function stopSpeech(): void {
  queue.length = 0
  haltCurrentAudio()
  setState({ status: 'idle', lastMessage: '已停止', lastAt: Date.now() })
}

// ---------- 快捷键控制 ----------

/** 全局静音开关。返回切换后的 muted 状态 */
export function toggleMute(): boolean {
  const muted = !state.muted
  setState({
    muted,
    status: muted ? 'muted' : 'idle',
    lastMessage: muted ? '已静音（快捷键）' : '已恢复播报',
    lastAt: Date.now(),
  })
  if (muted) {
    // 静音要「立刻」安静下来：正在播的这条也得掐掉，不能等它念完
    queue.length = 0
    haltCurrentAudio()
  } else {
    void drain()
  }
  log(muted ? '快捷键静音' : '快捷键恢复')
  return muted
}

/** 暂停若干秒，到点自动恢复 */
export function pauseFor(seconds: number): void {
  const pausedUntil = Date.now() + seconds * 1000
  setState({
    pausedUntil,
    status: 'paused',
    lastMessage: `已暂停 ${seconds} 秒`,
    lastAt: Date.now(),
  })
  queue.length = 0
  haltCurrentAudio()
  log(`快捷键暂停 ${seconds} 秒`)
  setTimeout(
    () => {
      if (Date.now() >= state.pausedUntil) {
        setState({
          pausedUntil: 0,
          status: 'idle',
          lastMessage: '暂停结束，已恢复播报',
          lastAt: Date.now(),
        })
      }
    },
    seconds * 1000 + 100,
  )
}
