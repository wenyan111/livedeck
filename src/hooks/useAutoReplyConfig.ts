import type { ClonedVoice, VoiceCloneMode } from 'shared/voiceClone'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { EVENTS, eventEmitter } from '@/utils/events'
import type { StringFilterConfig } from '@/utils/filter'
import { mergeWithoutArray } from '@/utils/misc'
import type { PronunciationRule } from '@/utils/speechText'
import { useAccounts } from './useAccounts'
import type { EventMessageType } from './useAutoReply'

interface AutoReplyBaseConfig {
  entry: CommentListenerConfig['source']
  hideUsername: boolean
  comment: {
    keywordReply: {
      enable: boolean
      rules: {
        keywords: string[]
        contents: string[]
      }[]
    }
    aiReply: {
      enable: boolean
      prompt: string
      autoSend: boolean
    }
    /**
     * AI 智能过滤：在弹幕过滤关键词之后，用小模型判断该评论是否需要回复。
     * - enable 为 true 时，每条评论会先经过 AI 判定
     * - 判定为「不回复」(reply: false) 则直接过滤，不进入任何回复流程
     * - 判定为「回复」(reply: true) 则照常交给关键词回复 / AI 回复
     * - useReplyModel 为 true 时复用【AI回复】选项卡配置的模型；为 false 时使用下方独立的 provider/model
     */
    aiFilter: {
      enable: boolean
      prompt: string
      useReplyModel: boolean
      provider: string
      model: string
    }
    /**
     * 真 @（mention）回复。
     * 开启后，自动回复会先点击中控台评论列表里那条观众评论，让平台自动插入
     * `@昵称` 标识，再在后面追加回复正文——发出的是平台可识别的「回复该观众」，
     * 对方能收到通知；关闭时保持原有行为（正文里的 `{用户名}` 只是纯文本 @）。
     *
     * 目前仅巨量百应（buyin）、视频号（wxchannel）的中控台支持；其他平台即使开启也不会生效。
     */
    mentionReply: {
      enable: boolean
    }
    /**
     * AI 回复语音播报。只念回复内容（不是弹幕），默认走系统输出，
     * 也可以指定虚拟声卡，让推流软件当麦克风收进去（观众就能听到）。
     */
    tts: {
      enable: boolean
      /** 引擎：edge 免费（默认，播音腔）/ volc 豆包 TTS 3.0（真人感，需 API Key） */
      engine: 'edge' | 'volc'
      /** 火山引擎【语音控制台】的 API Key（不是方舟 ark- Key） */
      volcApiKey: string
      /** 豆包 TTS 3.0 音色 voice_type */
      volcVoice: string
      /** 情绪前缀，如 [开心]、[温柔]；3.0 映射为官方英文标签写在正文，2.0 放 context_texts */
      volcEmotion: string
      /** 声音复刻模式：预付费买 S_ 槽位 / 后付费自定义音色代号 */
      cloneMode: VoiceCloneMode
      /** 已复刻好的音色（speaker_id 可直接当 volcVoice 用） */
      voiceClones: ClonedVoice[]
      /** Edge TTS 音色短名，见 CHINESE_VOICES */
      voice: string
      /** 语速，如 '+10%' / '-20%' */
      rate: string
      /** 音量，如 '+0%' */
      volume: string
      /**
       * 播报输出到哪块声卡（'' = 系统默认）。
       * 选 BlackHole / VB-CABLE 这类虚拟声卡，推流软件把同一块选成麦克风，观众就能听到。
       * deviceId 是本机才有的一长串哈希，换机器/重装驱动会变，所以同时记名称用于找回。
       */
      outputDeviceId: string
      outputDeviceLabel: string
      /** 读音替换：商品名/品牌名/数字口径，念之前按字面量替换 */
      pronunciations: PronunciationRule[]
      /** 试听框的内容（记住上次输入，随配置迁移） */
      previewText: string
      /** 静音时是否跳过播报（快捷键切换，不写回配置） */
      muted?: boolean
    }
  }
  blockList: string[]
  filterKeywords: (string | FilterKeywordItem)[]
  ws?: {
    enable: boolean
    port: number
  }
}

export interface FilterKeywordItem {
  text: string
  matchType: 'exact' | 'fuzzy' | 'regex'
}

export type SimpleEventReplyMessage = string | { content: string; filter: StringFilterConfig }

export interface SimpleEventReply {
  enable: boolean
  messages: SimpleEventReplyMessage[]
  options?: Record<string, boolean>
}

type CompassExtraConfig = {
  [K in EventMessageType]: SimpleEventReply
}

type WechatChannelExtraConfig = {
  pinComment: {
    enable: boolean
    includeHost: boolean
    matchStr: string[]
  }
}

export type AutoReplyConfig = AutoReplyBaseConfig & CompassExtraConfig & WechatChannelExtraConfig

const defaultPrompt =
  '你是一个直播间的助手，负责回复观众的评论。请用简短友好的语气回复，不要超过50个字。'

const defaultAIFilterPrompt =
  '如果评论是在提问、咨询商品、求购买链接、表达购买意向、需要互动或明显期待回复，则判定为需要回复；如果是纯灌水、刷屏、无意义表情、广告引流或与直播间无关的内容，则判定为无需回复（直接过滤）。'

export const createDefaultConfig = (): AutoReplyConfig => {
  return {
    entry: 'control',
    hideUsername: false,
    comment: {
      keywordReply: {
        enable: false,
        rules: [],
      },
      aiReply: {
        enable: false,
        prompt: defaultPrompt,
        autoSend: false,
      },
      aiFilter: {
        enable: false,
        prompt: defaultAIFilterPrompt,
        useReplyModel: true,
        provider: 'deepseek',
        model: '',
      },
      mentionReply: {
        enable: false,
      },
      tts: {
        enable: false,
        engine: 'edge',
        volcApiKey: '',
        volcVoice: 'multi_female_huoliyingxiao_nv_v3_uranus_bigtts',
        volcEmotion: '[开心]',
        cloneMode: 'postpaid',
        voiceClones: [],
        voice: 'zh-CN-XiaoxiaoNeural',
        rate: '+0%',
        volume: '+0%',
        outputDeviceId: '',
        outputDeviceLabel: '',
        pronunciations: [],
        previewText: '欢迎来到直播间，这款现在有活动，喜欢的家人赶紧拍。',
      },
    },
    room_enter: {
      enable: false,
      messages: [],
    },
    room_like: {
      enable: false,
      messages: [],
    },
    subscribe_merchant_brand_vip: {
      enable: false,
      messages: [],
    },
    live_order: {
      enable: false,
      messages: [],
      options: {
        onlyReplyPaid: false,
      },
    },
    room_follow: {
      enable: false,
      messages: [],
    },
    ecom_fansclub_participate: {
      enable: false,
      messages: [],
    },
    pinComment: {
      enable: false,
      includeHost: false,
      matchStr: [],
    },
    blockList: [],
    filterKeywords: [],
    ws: {
      enable: false,
      port: 12354,
    },
  }
}

type DeepPartial<T> = T extends (...args: unknown[]) => unknown
  ? T
  : T extends Array<infer U>
    ? Array<DeepPartial<U>>
    : T extends object
      ? {
          [P in keyof T]?: DeepPartial<T[P]>
        }
      : T

interface AutoReplyConfigStore {
  contexts: Record<string, { config: AutoReplyConfig }>
  updateConfig: (accountId: string, configUpdates: DeepPartial<AutoReplyConfig>) => void
}

export const useAutoReplyConfigStore = create<AutoReplyConfigStore>()(
  persist(
    immer(set => {
      eventEmitter.on(EVENTS.ACCOUNT_REMOVED, (accountId: string) => {
        set(state => {
          delete state.contexts[accountId]
        })
      })

      const ensureContext = (state: AutoReplyConfigStore, accountId: string) => {
        if (!state.contexts[accountId]) {
          state.contexts[accountId] = { config: createDefaultConfig() }
        }
        return state.contexts[accountId]
      }

      return {
        contexts: {},
        updateConfig: (accountId, configUpdates) =>
          set(state => {
            const context = ensureContext(state, accountId)
            const newConfig = mergeWithoutArray(context.config, configUpdates)
            context.config = newConfig
          }),
      }
    }),
    {
      name: 'auto-reply',
      version: 2,
      storage: createJSONStorage(() => localStorage),
    },
  ),
)

export const useAutoReplyConfig = () => {
  const store = useAutoReplyConfigStore()
  const currentAccountId = useAccounts(ctx => ctx.currentAccountId)
  const config = mergeWithoutArray(
    createDefaultConfig(),
    store.contexts[currentAccountId]?.config ?? {},
  )

  return {
    config,
    updateKeywordRules: (rules: AutoReplyConfig['comment']['keywordReply']['rules']) => {
      store.updateConfig(currentAccountId, {
        comment: { keywordReply: { rules } },
      })
    },
    updateAIReplySettings: (settings: DeepPartial<AutoReplyConfig['comment']['aiReply']>) => {
      store.updateConfig(currentAccountId, { comment: { aiReply: settings } })
    },
    updateAIFilterSettings: (settings: DeepPartial<AutoReplyConfig['comment']['aiFilter']>) => {
      store.updateConfig(currentAccountId, { comment: { aiFilter: settings } })
    },
    updateMentionReplyEnabled: (enable: boolean) => {
      store.updateConfig(currentAccountId, { comment: { mentionReply: { enable } } })
    },
    updateTTSConfig: (settings: DeepPartial<AutoReplyConfig['comment']['tts']>) => {
      store.updateConfig(currentAccountId, { comment: { tts: settings } })
    },
    updateGeneralSettings: (
      settings: DeepPartial<Pick<AutoReplyConfig, 'entry' | 'hideUsername'>>,
    ) => {
      store.updateConfig(currentAccountId, settings)
    },
    updateEventReplyContents: (
      replyType: EventMessageType,
      contents: SimpleEventReplyMessage[],
    ) => {
      store.updateConfig(currentAccountId, {
        [replyType]: { messages: contents },
      })
    },
    updateBlockList: (blockList: string[]) => {
      store.updateConfig(currentAccountId, { blockList })
    },
    updateFilterKeywords: (filterKeywords: (string | FilterKeywordItem)[]) => {
      store.updateConfig(currentAccountId, { filterKeywords })
    },
    updateKeywordReplyEnabled: (enable: boolean) => {
      store.updateConfig(currentAccountId, {
        comment: { keywordReply: { enable } },
      })
    },
    updateEventReplyEnabled: (replyType: EventMessageType, enable: boolean) => {
      store.updateConfig(currentAccountId, {
        [replyType]: { enable },
      })
    },
    updateEventReplyOptions: <T extends EventMessageType>(
      replyType: T,
      options: AutoReplyConfig[T]['options'],
    ) => {
      store.updateConfig(currentAccountId, {
        [replyType]: { options },
      })
    },
    updateWSConfig: (wsConfig: DeepPartial<AutoReplyConfig['ws']>) => {
      store.updateConfig(currentAccountId, { ws: wsConfig })
    },
    updatePinCommentConfig: (pinCommentConfig: DeepPartial<AutoReplyConfig['pinComment']>) => {
      store.updateConfig(currentAccountId, {
        pinComment: pinCommentConfig,
      })
    },
  }
}
