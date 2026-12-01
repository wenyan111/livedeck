import { globalShortcut } from 'electron'
import type { TtsSpeakOptions } from 'shared/electron-api'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { createLogger } from '#/logger'
import { edgeTtsService } from '#/services/tts/EdgeTtsService'
import { voiceCloneService } from '#/services/tts/VoiceCloneService'
import { volcTtsService } from '#/services/tts/VolcTtsService'
import { virtualAudioDriverService } from '#/services/VirtualAudioDriverService'
import { typedIpcMainHandle } from '#/utils/ipc'
import windowManager from '#/windowManager'

const logger = createLogger('TTS').scope('快捷键')
const synthLogger = createLogger('TTS')

/**
 * 引擎路由：选了豆包就走豆包 3.0；豆包失败自动回退 Edge，保证不哑。
 * 语速 UI 用的是 '+30%' 这种，豆包要倍数，这里做一次转换。
 */
/** 豆包音频缓存：固定话术不用每次都花钱合成 */
const volcCache = new Map<string, Buffer>()
const MAX_VOLC_CACHE = 100

async function synthesize(options: TtsSpeakOptions, useCache = true): Promise<Buffer> {
  // 试听(preview)不走缓存，否则改了设置听不到新效果
  const cacheable = options.engine === 'volc' && useCache
  const key = [
    options.text,
    options.emotion ?? '',
    options.volcVoice ?? '',
    options.rate ?? '',
  ].join('|')
  if (cacheable) {
    const hit = volcCache.get(key)
    if (hit) {
      volcCache.delete(key)
      volcCache.set(key, hit)
      synthLogger.info('命中豆包音频缓存（免计费）')
      return hit
    }
  }

  if (options.engine === 'volc' && options.apiKey?.trim()) {
    const speedRatio = options.rate ? 1 + Number.parseInt(options.rate, 10) / 100 : 1
    try {
      const buffer = await volcTtsService.synthesize({
        text: `${options.emotion ?? ''}${options.text}`.trim(),
        apiKey: options.apiKey,
        voice: options.volcVoice,
        speedRatio: Number.isFinite(speedRatio) ? speedRatio : 1,
      })
      if (cacheable) {
        volcCache.set(key, buffer)
        if (volcCache.size > MAX_VOLC_CACHE) {
          const oldest = volcCache.keys().next().value
          if (oldest) volcCache.delete(oldest)
        }
      }
      return buffer
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      synthLogger.warn(`豆包合成失败，回退 Edge：${reason}`)
    }
  }
  return edgeTtsService.synthesize(options)
}

/** Alt+Shift+S 静音/恢复；Alt+Shift+P 暂停 30 秒 */
const SHORTCUTS: { accelerator: string; action: 'toggleMute' | 'pause30' }[] = [
  { accelerator: 'Alt+Shift+S', action: 'toggleMute' },
  { accelerator: 'Alt+Shift+P', action: 'pause30' },
]

function notifyRenderer(action: 'toggleMute' | 'pause30'): void {
  windowManager.send(IPC_CHANNELS.tasks.tts.shortcutTriggered, action)
}

export function setupTtsIpcHandlers(): void {
  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.speak, async (_event, options) => {
    const buffer = await synthesize(options)
    return `data:audio/mpeg;base64,${buffer.toString('base64')}`
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.preview, async (_event, options) => {
    const buffer = await synthesize(options, false)
    return `data:audio/mpeg;base64,${buffer.toString('base64')}`
  })

  // 渲染层挂载时注册一次。重复注册同一个 accelerator 会返回 false，不报错。
  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.registerShortcuts, () => {
    let allOk = true
    for (const { accelerator, action } of SHORTCUTS) {
      if (globalShortcut.isRegistered(accelerator)) continue
      const ok = globalShortcut.register(accelerator, () => {
        logger.info(`按下 ${accelerator} → ${action}`)
        notifyRenderer(action)
      })
      if (!ok) {
        allOk = false
        logger.warn(`快捷键注册失败（可能被其他软件占用）：${accelerator}`)
      }
    }
    return allOk
  })

  // 声音复刻：上传音频训练 / 查训练状态。错误走返回值，不抛给渲染层
  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.cloneVoice, async (_event, options) => {
    return voiceCloneService.train(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.queryClonedVoice, async (_event, params) => {
    return voiceCloneService.query(params.apiKey, params.speakerId, params.mode)
  })

  // 虚拟声卡安装包：下载 / 取消 / 重新定位。装驱动本身交给系统安装器
  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.downloadDriver, async (_event, id) => {
    return virtualAudioDriverService.download(id)
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.cancelDriverDownload, (_event, id) => {
    virtualAudioDriverService.cancel(id)
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.tts.revealDriverFile, (_event, id) => {
    virtualAudioDriverService.reveal(id)
  })
}
