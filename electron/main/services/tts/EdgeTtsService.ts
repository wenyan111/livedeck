/**
 * Edge 免费在线 TTS 服务。
 *
 * 走微软 Edge「朗读」用的公开端点，不需要 API key、不需要额外安装软件。
 * 只负责把文本变成 mp3 Buffer，播放交给渲染层（本地扬声器 / 虚拟声卡由那边选）。
 *
 * 两个必须守住的坑：
 * 1. 微软要求 Sec-MS-GEC 令牌，5 分钟一变，裸连 403 —— 见 gecToken.ts
 * 2. 二进制音频帧前面带 `Path:audio\r\n` 协议头，每帧都要剥，否则 mp3 头部是垃圾
 */

import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import WebSocket from 'ws'
import { createLogger } from '#/logger'
import { generateSecMsGec } from './gecToken'

const BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud'
const CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
// 与官方 edge-tts 对齐的 Chromium 版本，GEC 版本头必须与之匹配
const CHROMIUM_VERSION = '143.0.3650.75'
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_VERSION}`

const AUDIO_FORMAT = 'audio-24khz-48kbitrate-mono-mp3'
const SYNTHESIZE_TIMEOUT_MS = 15_000
/** 队列上限：回复可以丢，声音不能落后直播画面几分钟 */
const MAX_QUEUE_DEPTH = 8

export interface TtsVoiceOption {
  shortName: string
  label: string
}

/** 常用中文音色。列表固定，不额外请求 voices 接口（那也是一次网络往返） */
export const CHINESE_VOICES: TtsVoiceOption[] = [
  { shortName: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女' },
  { shortName: 'zh-CN-YunxiNeural', label: '云希 · 男' },
  { shortName: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女' },
  { shortName: 'zh-CN-YunjianNeural', label: '云健 · 男' },
  { shortName: 'zh-CN-liaoning-XiaobeiNeural', label: '晓贝 · 东北女' },
  { shortName: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西女' },
]

export interface SpeakOptions {
  text: string
  voice?: string
  /** 语速，形如 '+10%' / '-20%' */
  rate?: string
  /** 音量，形如 '+0%' */
  volume?: string
  /** 音调，形如 '+0Hz' */
  pitch?: string
}

interface QueueItem {
  options: SpeakOptions
  resolve: (buffer: Buffer) => void
  reject: (error: Error) => void
}

const escapeXml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

/** 固定文本缓存上限，防止长时间直播无限增长 */
const MAX_AUDIO_CACHE = 100

export class EdgeTtsService {
  private logger = createLogger('TTS').scope('Edge')
  private queue: QueueItem[] = []
  private running = false
  private gecCache: { token: string; expiresAt: number } | null = null
  private cacheDir: string
  /** 已合成过的音频：关键词回复等固定文本第二次就能瞬间出声 */
  private audioCache = new Map<string, Buffer>()

  constructor() {
    this.cacheDir = path.join(app.getPath('userData'), 'tts-cache')
  }

  private cacheKey(options: SpeakOptions): string {
    return [
      options.text.trim(),
      options.voice || '',
      options.rate || '',
      options.volume || '',
      options.pitch || '',
    ].join('|')
  }

  /** 令牌 5 分钟一变，缓存 4 分钟避免边界失效 */
  private getGec(): string {
    if (this.gecCache && Date.now() < this.gecCache.expiresAt) return this.gecCache.token
    const token = generateSecMsGec()
    this.gecCache = { token, expiresAt: Date.now() + 4 * 60 * 1000 }
    return token
  }

  /**
   * 合成语音。走串行队列：并发多条 WebSocket 容易被服务端限流，而且播报本来就要排队。
   * 队列满时直接拒绝——宁可漏播一条，不能让声音越积越落后于画面。
   */
  async synthesize(options: SpeakOptions): Promise<Buffer> {
    const text = options.text.trim()
    if (!text) throw new Error('播报文本为空')

    if (this.queue.length >= MAX_QUEUE_DEPTH) {
      throw new Error(`播报队列已满（${MAX_QUEUE_DEPTH} 条），本条已丢弃`)
    }

    return new Promise<Buffer>((resolve, reject) => {
      this.queue.push({ options: { ...options, text }, resolve, reject })
      void this.drain()
    })
  }

  private async drain(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()
        if (!item) break
        try {
          const key = this.cacheKey(item.options)
          const cached = this.audioCache.get(key)
          let buffer: Buffer
          if (cached) {
            // LRU：命中后放回末尾，淘汰最久没用的
            this.audioCache.delete(key)
            this.audioCache.set(key, cached)
            buffer = cached
            this.logger.info(`命中音频缓存（免网络往返）：${item.options.text.slice(0, 30)}`)
          } else {
            buffer = await this.synthesizeOnce(item.options)
            this.audioCache.set(key, buffer)
            if (this.audioCache.size > MAX_AUDIO_CACHE) {
              const oldest = this.audioCache.keys().next().value
              if (oldest) this.audioCache.delete(oldest)
            }
          }
          item.resolve(buffer)
        } catch (error) {
          item.reject(error instanceof Error ? error : new Error(String(error)))
        }
      }
    } finally {
      this.running = false
    }
  }

  private async synthesizeOnce(options: SpeakOptions): Promise<Buffer> {
    const voice = options.voice || CHINESE_VOICES[0].shortName
    const rate = options.rate || '+0%'
    const volume = options.volume || '+0%'
    const pitch = options.pitch || '+0Hz'
    const text = options.text
    const requestId = randomUUID().replaceAll('-', '')

    const url =
      `wss://${BASE_URL}/edge/v1?TrustedClientToken=${CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${encodeURIComponent(this.getGec())}` +
      `&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}` +
      `&ConnectionId=${randomUUID().replaceAll('-', '')}`

    return new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      let settled = false
      let receivedAudio = false

      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ws.close()
        if (error) {
          this.logger.error(`合成失败：${error.message}`)
          reject(error)
        } else {
          resolve(Buffer.concat(chunks))
        }
      }

      const timer = setTimeout(() => finish(new Error('语音合成超时')), SYNTHESIZE_TIMEOUT_MS)

      const ws = new WebSocket(url, {
        origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
          Pragma: 'no-cache',
          'Cache-Control': 'no-cache',
        },
      })

      const audioHeader = Buffer.from('Path:audio\r\n')
      ws.on('message', (raw: Buffer, isBinary: boolean) => {
        if (!isBinary) {
          const text = raw.toString('utf8')
          if (text.includes('turn.end')) {
            if (!receivedAudio) finish(new Error('服务端未返回音频'))
            else finish()
          }
          return
        }

        // 每帧都带协议头，必须逐帧剥离；只剥第一帧会让后面每帧都混进垃圾字节
        const index = raw.indexOf(audioHeader)
        const audio = index >= 0 ? raw.subarray(index + audioHeader.length) : raw
        if (audio.length > 0) {
          chunks.push(audio)
          receivedAudio = true
        }
      })

      ws.on('error', error => finish(error))
      ws.on('close', () => {
        if (!settled) finish(new Error('语音服务连接提前关闭'))
      })

      ws.on('open', () => {
        const config = {
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: false,
                  wordBoundaryEnabled: false,
                },
                outputFormat: AUDIO_FORMAT,
              },
            },
          },
        }
        const configMessage =
          `X-Timestamp:${Date()}\r\nContent-Type:application/json; charset=utf-8\r\n` +
          `Path:speech.config\r\n\r\n${JSON.stringify(config)}`
        ws.send(configMessage, { compress: true }, error => {
          if (error) finish(error)
        })

        const ssml =
          `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>` +
          `<voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='${volume}'>` +
          `${escapeXml(text)}</prosody></voice></speak>`
        const ssmlMessage =
          `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\n` +
          `X-Timestamp:${Date()}Z\r\nPath:ssml\r\n\r\n${ssml}`
        ws.send(ssmlMessage, { compress: true }, error => {
          if (error) finish(error)
        })
      })
    })
  }

  /** 试听用：合成后落盘到 userData，返回数据 URL 给渲染层播放 */
  async synthesizeForPreview(options: SpeakOptions): Promise<string> {
    const buffer = await this.synthesize(options)
    await fs.mkdir(this.cacheDir, { recursive: true })
    const file = path.join(this.cacheDir, `preview-${Date.now()}.mp3`)
    await fs.writeFile(file, buffer)
    this.logger.info(`试听音频已生成：${buffer.length} 字节`)
    return `data:audio/mpeg;base64,${buffer.toString('base64')}`
  }
}

export const edgeTtsService = new EdgeTtsService()
