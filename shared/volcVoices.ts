import { isClonedVoiceId } from './voiceClone'

/**
 * 豆包语音合成音色目录。
 *
 * 关键：**音色和资源 ID 必须成对**——3.0 音色只能配 `seed-tts-3.0`，2.0 只能配 `seed-tts-2.0`，
 * 配错了服务端报 45000000 / 45000030。所以资源 ID 跟着音色走，不再全局写死一个。
 *
 * 为什么同时留 2.0：3.0 是较新的版本，不少账号开通的是 2.0（或者 3.0 还要单独申请）。
 * 用户报 45000030「requested resource not granted」时，换一个「2.0 ·」开头的音色通常立刻能用。
 *
 * 音色 ID 均取自官方音色列表（3.0: docs/…/voice-list-3-0-1；2.0: docs/…/tone-list-3）。
 */
export interface VolcVoice {
  /** voice_type / speaker */
  value: string
  label: string
  /** X-Api-Resource-Id，必须与音色同代 */
  resourceId: 'seed-tts-3.0' | 'seed-tts-2.0'
}

export const VOLC_VOICES: VolcVoice[] = [
  // ---- 3.0：真人感最强，但需要账号开通 3.0 ----
  {
    value: 'multi_female_huoliyingxiao_nv_v3_uranus_bigtts',
    label: '3.0 · 活力小满',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_female_yingxiaokefu_xiaonan_v3_uranus_bigtts',
    label: '3.0 · 营销小楠',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_female_tuanzi_v3_uranus_bigtts',
    label: '3.0 · 团子',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_female_wenrouxiaoya_v3_uranus_bigtts',
    label: '3.0 · 温柔小雅',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_female_qiaopinv_v3_uranus_bigtts',
    label: '3.0 · 俏皮女声',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_female_zhixingnv_v3_uranus_bigtts',
    label: '3.0 · 知性女声',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_male_taocheng_v3_uranus_bigtts',
    label: '3.0 · 小天',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_male_m191_v3_uranus_bigtts',
    label: '3.0 · 云舟',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_male_kailangdidi_v3_uranus_bigtts',
    label: '3.0 · 开朗弟弟',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_male_yangguangqingnian_v3_uranus_bigtts',
    label: '3.0 · 阳光青年',
    resourceId: 'seed-tts-3.0',
  },
  {
    value: 'multi_male_lanyinmianbao_v3_uranus_bigtts',
    label: '3.0 · 懒音绵宝',
    resourceId: 'seed-tts-3.0',
  },

  // ---- 2.0：多数账号默认开通，3.0 报未授权时的退路 ----
  {
    value: 'zh_female_liuchangnv_uranus_bigtts',
    label: '2.0 · 流畅女声',
    resourceId: 'seed-tts-2.0',
  },
  {
    value: 'zh_female_zhixingnv_uranus_bigtts',
    label: '2.0 · 知性女声',
    resourceId: 'seed-tts-2.0',
  },
  {
    value: 'zh_male_guanggaojieshuo_uranus_bigtts',
    label: '2.0 · 广告解说',
    resourceId: 'seed-tts-2.0',
  },
  {
    value: 'zh_male_cixingjieshuonan_uranus_bigtts',
    label: '2.0 · 磁性解说男声',
    resourceId: 'seed-tts-2.0',
  },
  {
    value: 'zh_female_gaolengyujie_uranus_bigtts',
    label: '2.0 · 高冷御姐',
    resourceId: 'seed-tts-2.0',
  },
]

const DEFAULT_RESOURCE_ID = 'seed-tts-3.0'

/** 声音复刻音色走老端点的 ICL 2.0 资源，不是 TTS 3.0 */
export const CLONED_VOICE_RESOURCE_ID = 'seed-icl-2.0'

/** 按音色找资源 ID；用户手填了目录外的音色时按 3.0 试（3.0 音色都以 multi_ 开头） */
export function resourceIdForVoice(voice: string): string {
  const hit = VOLC_VOICES.find(v => v.value === voice)
  if (hit) return hit.resourceId
  // 🔴 复刻音色（S_ / icl_ / custom_）只能走 ICL 2.0，不能拿 3.0 端点打
  if (isClonedVoiceId(voice)) return CLONED_VOICE_RESOURCE_ID
  if (voice.startsWith('zh_') || voice.startsWith('ICL_')) return 'seed-tts-2.0'
  return DEFAULT_RESOURCE_ID
}
