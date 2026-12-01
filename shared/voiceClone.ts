/**
 * 火山引擎「声音复刻大模型」相关共享定义。
 *
 * 🔴 复刻音色和 3.0 预设音色是两套东西：3.0 只认 multi_ 开头的官方音色，
 * 复刻出来的 S_/icl_/custom_ 音色必须走老端点 + X-Api-Resource-Id: seed-icl-2.0。
 * 模型对比表见 docs.volcengine.com/docs/6561/2499930。
 */

/** 预付费：控制台买音色槽位，拿到 S_ 开头的 ID；后付费：开通音色服务后自定义 ID */
export type VoiceCloneMode = 'prepaid' | 'postpaid'

export const VOICE_CLONE_BASE_URL = 'https://openspeech.bytedance.com/api/v3/tts'

/** 音色训练接口的固定占位值（后付费模式用它，真正的名字放 custom_speaker_id） */
export const CUSTOM_SPEAKER_ID_PLACEHOLDER = 'custom_speaker_id'

export interface ClonedVoice {
  /** 真正传给合成接口的 speaker_id */
  id: string
  /** 界面显示名 */
  label: string
  mode: VoiceCloneMode
  createdAt: number
  /** 本地记录状态，服务端真实状态用 query 查 */
  status: 'ready' | 'training' | 'failed'
}

/**
 * 复刻音色 ID 识别。官方复刻 ID 形如 S_xxx / icl_xxx；后付费自定义以 custom_ 开头。
 * custom_mix_bigtts 是官方混音音色，不是复刻，必须排除。
 */
export function isClonedVoiceId(id: string): boolean {
  if (id === CUSTOM_SPEAKER_ID_PLACEHOLDER || id.startsWith('custom_mix_')) return false
  return /^(S_|icl_|ICL_|custom_)/.test(id)
}

/** 后付费自定义音色 ID 的取名规则（来自声音复刻 API-V3 文档） */
export function validateCustomSpeakerId(id: string): string | undefined {
  if (id.length < 8 || id.length > 256) return '音色代号长度要 8~256 个字符'
  if (!/^[A-Za-z]/.test(id)) return '音色代号要以英文字母开头'
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return '只能用英文字母、数字、- 和 _'
  if (/[-_]$/.test(id)) return '音色代号不能以 - 或 _ 结尾'
  if (
    /^(S_|ICL_|MIX_|DiT_|BV|[a-z]{2}_|(wvae|moon|mercury|venus|earth|mars|jupiter|saturn|uranus|neptune|pluto|umm)_)/i.test(
      id,
    )
  )
    return '这个名字和官方音色冲突了，换个名字'
  if (/_((bigtts)(_cc)?|tob|cs_tob|streaming)$/i.test(id)) return '结尾不能用官方音色后缀'
  return undefined
}
