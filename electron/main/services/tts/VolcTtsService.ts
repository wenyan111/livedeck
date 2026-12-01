/**
 * 火山引擎豆包语音合成：3.0 音色走新端点，2.0 音色走老的 V3 Chunked 接口。
 * 鉴权只要一个 X-Api-Key（**语音控制台**的 key，不是方舟 ark- key）。
 *
 * 🔴 情绪控制两套机制，别混用（2026-11-30 查官方文档确认）：
 * 1. 3.0：官方英文 inline tag 直接写在 text 开头，如 `[happy]欢迎来到直播间`。
 *    标签本身不会被朗读；UI 里存的 `[开心]` 是中文展示值，主进程映射成 `[happy]`。
 *    不要把中文词塞进 voice_settings.instructions（那是表达指令，如 ["温柔自然"]），
 *    也不要塞进 2.0 的 context_texts——3.0 上都不按情绪标签生效。
 * 2. 2.0：从正文剥离中文词，放进 additions.context_texts（不计费）。
 *
 * 3.0 响应是按行的 JSONL（event: ready/audio/final），audio 是 base64；
 * 2.0 响应是逐行 JSON stream，data 是 base64，code 20000000 是结束标记不是错误。
 */

import { randomUUID } from 'node:crypto'
import { CLONED_VOICE_RESOURCE_ID, resourceIdForVoice, VOLC_VOICES } from 'shared/volcVoices'
import { createLogger } from '#/logger'

/**
 * 两套端点，资源和音色互不相通，别混用：
 * - 3.0 音色 → 3.0 端点，靠 model_id 指定模型，**不带** X-Api-Resource-Id
 * - 2.0 及更早 → 老端点，靠 X-Api-Resource-Id 指定资源
 * 拿 3.0 音色打老端点会报 45000030「requested resource not granted」，
 * 即使控制台里 3.0 已开通也一样——老端点根本没有 3.0 这个资源。
 */
const TTS3_ENDPOINT = 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech'
const TTS3_MODEL = 'doubao-seed-tts-3.0'
const SEED_TTS_3 = 'seed-tts-3.0'
const API_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'
const TIMEOUT_MS = 20_000

/**
 * UI 存的中文情绪值 → 豆包 3.0 官方英文 inline tag。
 * 标签清单见火山文档 audio-emotion-tag-inline-best-practices；官方明确说 API 要用英文标签，
 * `[开心]` 这种中文内容会被查表过滤掉，情绪不生效。多个情绪只取第一个能映射的，避免标签堆叠。
 */
const EMOTION_INLINE_TAG: Record<string, string> = {
  开心: '[happy]',
  温柔: '[soft]',
  兴奋: '[excited]',
  热情: '[happy]', // 官方标签表没有「热情」，用 [happy] 近似正向热情
}

export interface VolcSpeakOptions {
  text: string
  apiKey: string
  voice?: string
  /** 情绪标记，如 [开心]，可多个连写。仅 3.0/2.0 音色支持 */
  emotion?: string
  /** 语速倍率，如 1.0 / 1.2，映射自 UI 的 +20% */
  speedRatio?: number
}

/** 适合直播带货的音色（含资源 ID），完整列表见火山文档 voice-list-3-0-1 / tone-list-3 */
export { VOLC_VOICES }

export const VOLC_EMOTIONS = [
  { value: '', label: '不指定（自然演绎）' },
  { value: '[开心]', label: '开心' },
  { value: '[温柔]', label: '温柔' },
  { value: '[兴奋]', label: '兴奋' },
  { value: '[热情]', label: '热情' },
]

/** 把开头的 [开心][温柔] 之类标记拆出来，正文里出现的方括号不动 */
function extractEmotion(text: string): { cleanText: string; emotionWords: string[] } {
  const matches = text.match(/^(\[(?:[^\]]{1,8})\])+/)?.[0] ?? ''
  const emotionWords = [...matches.matchAll(/\[([^\]]{1,8})\]/g)].map(m => m[1])
  return { cleanText: text.slice(matches.length).trim(), emotionWords }
}

/**
 * 把服务端返回码翻译成人能动手的话。
 * 用户截图报上来的就是原始 JSON（`code:45000030` + `requested resource not granted`），
 * 看着像程序错误，其实是「服务没开通」，提示必须指名去哪开。
 */
function describeFailure(status: number, body: string): string {
  let code = 0
  let message = ''
  try {
    const parsed = JSON.parse(body) as {
      code?: number
      message?: string
      header?: { code?: number; message?: string }
    }
    code = parsed.header?.code ?? parsed.code ?? 0
    message = parsed.header?.message ?? parsed.message ?? ''
  } catch {
    // 不是 JSON，退回原文
  }

  switch (code) {
    case 45000010:
      return 'API Key 无效：确认是「语音控制台」的 Key，且项目选的是开通服务的那个'
    case 45000030:
      return '语音合成服务没开通（或没授权给这把 Key）：去控制台「开通管理」开通；开不了就换个「2.0 ·」开头的音色，2.0 多数账号默认已开通'
    case 45000000:
      return '音色和资源对不上：换一个音色，或确认这个音色已开通'
    case 40402003:
      return '文本太长被拒了：把这条回复拆短一点'
    default:
      break
  }

  if (/quota exceeded/i.test(message)) return '并发超限：稍等一下再试'
  if (/invalid.?api.?key|unauthor/i.test(message))
    return 'API Key 无效或已禁用，去控制台重新复制一个'
  return message ? `豆包语音报错：${message}（code ${code || status}）` : `豆包语音 HTTP ${status}`
}

/** 3.0 JSONL 与 2.0 逐行 JSON 共用的事件形状 */
interface VolcStreamEvent {
  event?: string
  audio?: string
  data?: string
  code?: number
  message?: string
  error?: unknown
}

/**
 * 按行拆分 HTTP 流。官方明确说一个数据块可能含半行或多行，
 * 必须攒到换行符再解析；尾行没有换行符也要收尾。
 */
async function* readJsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<VolcStreamEvent> {
  const decoder = new TextDecoder()
  let buffer = ''
  const parseLine = (raw: string): VolcStreamEvent | undefined => {
    const line = raw.trim()
    if (!line) return undefined
    try {
      return JSON.parse(line) as VolcStreamEvent
    } catch {
      // 心跳/非 JSON 行忽略
      return undefined
    }
  }
  const reader = body.getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl = buffer.indexOf('\n')
      while (nl !== -1) {
        const parsed = parseLine(buffer.slice(0, nl))
        buffer = buffer.slice(nl + 1)
        if (parsed) yield parsed
        nl = buffer.indexOf('\n')
      }
    }
  } finally {
    reader.releaseLock()
  }
  const rest = parseLine(buffer + decoder.decode())
  if (rest) yield rest
}

export class VolcTtsService {
  private logger = createLogger('TTS').scope('豆包')

  async synthesize(options: VolcSpeakOptions): Promise<Buffer> {
    const apiKey = options.apiKey.trim()
    if (!apiKey) throw new Error('未配置豆包语音 API Key')
    if (apiKey.startsWith('ark-')) {
      throw new Error('这是方舟 Ark Key，语音合成要用「语音控制台」的 API Key')
    }

    const { cleanText, emotionWords } = extractEmotion(options.text)
    if (!cleanText) throw new Error('播报文本为空')

    const speaker = options.voice || VOLC_VOICES[0].value
    /** 资源 ID 决定走哪个端点：3.0 音色只在 3.0 端点存在 */
    const resourceId = resourceIdForVoice(speaker)

    this.logger.info(
      `合成请求：音色=${speaker}（${resourceId}），情绪=${emotionWords.join(',') || '无'}，字数=${cleanText.length}`,
    )

    return resourceId === SEED_TTS_3
      ? this.synthesize3(apiKey, speaker, cleanText, emotionWords, options.speedRatio)
      : this.synthesizeLegacy(
          apiKey,
          speaker,
          resourceId,
          cleanText,
          emotionWords,
          options.speedRatio,
        )
  }

  /**
   * 豆包语音合成 3.0：`voice.cn-beijing.volces.com/api/v3/text-to-speech/{音色}/streaming`
   *
   * 🔴 这是 2026-11-30 踩坑换来的：3.0 的资源和音色**只在 3.0 端点上存在**，
   * 打老的 openspeech 端点（哪怕把 X-Api-Resource-Id 写成 seed-tts-3.0）必然报
   * `45000030 requested resource not granted`——用户明明在控制台开通了也一样，
   * 因为老端点的资源只到 seed-tts-2.0。别再用老端点试 3.0。
   *
   * 响应是 JSONL：`{"event":"audio","audio":"<base64>"}`，结束是 `{"event":"final"}`，
   * 失败是 `{"event":"error","error":{...}}`（非 200 时正文里也有）。
   */
  private async synthesize3(
    apiKey: string,
    speaker: string,
    text: string,
    emotionWords: string[],
    speedRatio?: number,
  ): Promise<Buffer> {
    // 🔴 3.0 的情绪必须写在 text 里的官方英文 inline tag；中文词放 instructions 不生效。
    // 标签本身不会被朗读，多个情绪只取第一个能映射的（官方未定义堆叠优先级）。
    const inlineTag = emotionWords.map(word => EMOTION_INLINE_TAG[word]).find(Boolean)
    const body: Record<string, unknown> = {
      text: inlineTag ? `${inlineTag} ${text}` : text,
      model_id: TTS3_MODEL,
      output_format: { format: 'mp3', sample_rate: 24000 },
    }
    const voiceSettings: Record<string, unknown> = {}
    if (speedRatio && speedRatio !== 1) {
      voiceSettings.speed = Math.min(2, Math.max(0.5, speedRatio))
    }
    if (Object.keys(voiceSettings).length > 0) body.voice_settings = voiceSettings

    const response = await fetch(`${TTS3_ENDPOINT}/${encodeURIComponent(speaker)}/streaming`, {
      method: 'POST',
      headers: {
        'X-Api-Key': apiKey,
        'X-Request-Id': randomUUID(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '')
      this.logger.warn(`3.0 合成失败 HTTP ${response.status}：${errorBody.slice(0, 300)}`)
      throw new Error(describeFailure(response.status, errorBody))
    }
    if (!response.body) throw new Error('豆包语音未返回音频流')

    const chunks: Buffer[] = []
    for await (const event of readJsonLines(response.body)) {
      if (event.event === 'audio' && typeof event.audio === 'string') {
        chunks.push(Buffer.from(event.audio, 'base64'))
      } else if (event.event === 'error') {
        throw new Error(describeFailure(400, JSON.stringify(event)))
      }
      // ready / final / alignment 不需要处理
      void event
    }

    if (chunks.length === 0) throw new Error('豆包语音未返回音频数据')
    const audio = Buffer.concat(chunks)
    this.logger.info(`合成完成（3.0）：${audio.length} 字节`)
    return audio
  }

  /** 2.0 及更早音色：老的 openspeech 端点 + X-Api-Resource-Id */
  private async synthesizeLegacy(
    apiKey: string,
    speaker: string,
    resourceId: string,
    text: string,
    emotionWords: string[],
    speedRatio?: number,
  ): Promise<Buffer> {
    const additions: Record<string, unknown> = {}
    // 2.0 才用 context_texts：官方说只有第一个值有效，中文词直接传即可
    if (emotionWords.length > 0) additions.context_texts = emotionWords.slice(0, 1)
    if (speedRatio && speedRatio !== 1) additions.speed_ratio = speedRatio

    const payload = {
      user: { uid: 'livedeck' },
      req_params: {
        text,
        speaker,
        // 🔴 复刻音色必须指定 model 为「表现力增强版」，否则是标准版、情绪指令会被丢掉
        ...(resourceId === CLONED_VOICE_RESOURCE_ID ? { model: 'seed-tts-2.0-expressive' } : {}),
        audio_params: { format: 'mp3', sample_rate: 24000 },
        ...(Object.keys(additions).length > 0 ? { additions: JSON.stringify(additions) } : {}),
      },
    }

    const response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'X-Api-Key': apiKey,
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': randomUUID(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '')
      this.logger.warn(`合成失败 HTTP ${response.status}：${errorBody.slice(0, 300)}`)
      throw new Error(describeFailure(response.status, errorBody))
    }
    if (!response.body) throw new Error('豆包语音未返回音频流')

    const chunks: Buffer[] = []
    for await (const chunk of readJsonLines(response.body)) {
      if (typeof chunk.data === 'string') chunks.push(Buffer.from(chunk.data, 'base64'))
      // 20000000 = 正常结束标记；其它非 0 是错误
      if (typeof chunk.code === 'number' && chunk.code !== 0 && chunk.code !== 20000000) {
        throw new Error(`豆包语音错误 ${chunk.code}：${chunk.message || '未知错误'}`)
      }
    }

    if (chunks.length === 0) throw new Error('豆包语音未返回音频数据')
    const audio = Buffer.concat(chunks)
    this.logger.info(`合成完成：${audio.length} 字节`)
    return audio
  }
}

export const volcTtsService = new VolcTtsService()
