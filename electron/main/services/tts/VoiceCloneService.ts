/**
 * 火山引擎「声音复刻大模型」：上传一小段音频，训练出一个能当音色用的 speaker_id。
 *
 * 两个端点都只要语音控制台的 X-Api-Key（和 TTS 合成同一把），无需 appid/token：
 * - 训练：POST /api/v3/tts/voice_clone
 * - 查状态：POST /api/v3/tts/get_voice
 *
 * 🔴 预付费音色要先在控制台买槽位、拿 S_ 开头的 ID；后付费音色开通「声音复刻 2.0
 * + 后付费音色服务」后自定义 ID，请求里 speaker_id 固定写 custom_speaker_id，
 * 真正的名字放 custom_speaker_id 字段。
 */

import { randomUUID } from 'node:crypto'
import type { VoiceCloneResult, VoiceCloneTrainOptions } from 'shared/electron-api'
import {
  CUSTOM_SPEAKER_ID_PLACEHOLDER,
  VOICE_CLONE_BASE_URL,
  type VoiceCloneMode,
} from 'shared/voiceClone'
import { createLogger } from '#/logger'

const TRAIN_URL = `${VOICE_CLONE_BASE_URL}/voice_clone`
const QUERY_URL = `${VOICE_CLONE_BASE_URL}/get_voice`
const TIMEOUT_MS = 60_000

function describeFailure(body: string, status: number): string {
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
    // 非 JSON 正文，退回原文
  }

  if (code === 45000010 || /invalid.?api.?key/i.test(message))
    return 'API Key 无效：要用「语音控制台」的 Key，不是方舟 ark- Key'
  if (code === 45001109 || /WER/i.test(message))
    return '录音念的内容和填写的文本对不上，重录一段或把文本清空再试'
  if (code === 45000000 || /permission|not granted/i.test(message))
    return '音色没开通/没授权：控制台「开通管理」开通声音复刻 2.0；后付费还要单独开通音色服务'
  if (/training|quota|times/i.test(message)) return `训练次数或额度不够：${message}`
  if (/audio|format|decode/i.test(message)) return `音频不被接受（wav/mp3 最稳，≤10MB）：${message}`
  return message ? `声音复刻失败：${message}（code ${code || status}）` : `声音复刻 HTTP ${status}`
}

async function postJson(url: string, apiKey: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey,
      'X-Api-Request-Id': randomUUID(),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
}

function speakerFields(mode: VoiceCloneMode, id: string): Record<string, string> {
  return mode === 'prepaid'
    ? { speaker_id: id }
    : { speaker_id: CUSTOM_SPEAKER_ID_PLACEHOLDER, custom_speaker_id: id }
}

export class VoiceCloneService {
  private logger = createLogger('TTS').scope('声音复刻')

  /** 上传音频并触发训练。服务端 status 2/4 即训练完成，可立即当音色合成。 */
  async train(options: VoiceCloneTrainOptions): Promise<VoiceCloneResult> {
    const apiKey = options.apiKey.trim()
    if (!apiKey) return { ok: false, error: '先填语音控制台的 API Key' }
    if (apiKey.startsWith('ark-'))
      return { ok: false, error: '这是方舟 Ark Key，声音复刻要用语音控制台的 Key' }
    if (!options.audioBase64) return { ok: false, error: '先选一段录音' }
    if (!options.speakerId) {
      return {
        ok: false,
        error: options.mode === 'prepaid' ? '填入控制台买的 S_ 音色 ID' : '给这个音色起个代号',
      }
    }

    const extraParams: Record<string, unknown> = {}
    if (options.demoText) extraParams.demo_text = options.demoText

    const body: Record<string, unknown> = {
      ...speakerFields(options.mode, options.speakerId),
      audio: {
        data: options.audioBase64,
        ...(options.audioFormat ? { format: options.audioFormat } : {}),
      },
      language: options.language ?? 0,
      ...(Object.keys(extraParams).length > 0 ? { extra_params: extraParams } : {}),
      ...(options.text ? { text: options.text } : {}),
    }

    try {
      const response = await postJson(TRAIN_URL, apiKey, body)
      const raw = await response.text()
      if (!response.ok) {
        this.logger.warn(`训练失败 HTTP ${response.status}：${raw.slice(0, 400)}`)
        return { ok: false, error: describeFailure(raw, response.status) }
      }
      const data = JSON.parse(raw) as {
        speaker_id?: string
        status?: number
        available_training_times?: number
        speaker_status?: { demo_audio?: string }[]
      }
      this.logger.info(
        `训练返回：speaker=${data.speaker_id} status=${data.status} 剩余次数=${data.available_training_times ?? '-'}`,
      )
      const status = data.status ?? 1
      return {
        ok: status === 2 || status === 4,
        speakerId: data.speaker_id || options.speakerId,
        status,
        availableTrainingTimes: data.available_training_times,
        demoAudio: data.speaker_status?.find(s => s.demo_audio)?.demo_audio,
        error: status === 1 ? '正在训练中，稍点「查询状态」再看' : undefined,
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      this.logger.warn(`训练请求异常：${reason}`)
      return { ok: false, error: `声音复刻请求失败：${reason}` }
    }
  }

  /** 查询训练状态。status 2(Success)/4(Active) 都能直接合成。 */
  async query(apiKey: string, speakerId: string, mode: VoiceCloneMode): Promise<VoiceCloneResult> {
    const key = apiKey.trim()
    if (!key) return { ok: false, error: '先填语音控制台的 API Key' }
    if (!speakerId) return { ok: false, error: '没有可查询的音色' }

    try {
      const response = await postJson(QUERY_URL, key, speakerFields(mode, speakerId))
      const raw = await response.text()
      if (!response.ok) {
        this.logger.warn(`查询失败 HTTP ${response.status}：${raw.slice(0, 400)}`)
        return { ok: false, error: describeFailure(raw, response.status) }
      }
      const data = JSON.parse(raw) as {
        speaker_id?: string
        status?: number
        available_training_times?: number
        speaker_status?: { demo_audio?: string }[]
      }
      const status = data.status ?? 0
      return {
        ok: status === 2 || status === 4,
        speakerId: data.speaker_id || speakerId,
        status,
        availableTrainingTimes: data.available_training_times,
        demoAudio: data.speaker_status?.find(s => s.demo_audio)?.demo_audio,
        error: status === 1 ? '还在训练中，晚点再查' : undefined,
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return { ok: false, error: `查询音色状态失败：${reason}` }
    }
  }
}

export const voiceCloneService = new VoiceCloneService()
