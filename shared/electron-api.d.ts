import type { LogMessage } from 'electron-log'
import type { ProgressInfo, UpdateDownloadedEvent } from 'electron-updater'
import type { DashboardSnapshot, DouyinDashboardConfig } from './dashboard'
import type { LedgerRecord } from './dataEntryLedger'
import type { DataEntrySectionsState } from './dataEntrySections'
import type { DataEntrySavedState } from './dataEntryState'
import { IPC_CHANNELS } from './ipcChannels'
import type { LedgerSyncConfig } from './ledgerSync'
import type { LiveReportColumn } from './liveReportColumns'
import type { ProductInfo, ProductLibrary } from './productInfo'
import type { VirtualAudioDriverId } from './virtualAudioDrivers'
import type { VoiceCloneMode } from './voiceClone'

/** 一个板块 = 一个工作表：各平台字段不一样，不能挤在同一张表里（2026-11-06 用户要求） */
export type LedgerSheetPayload = {
  /** 工作表名（板块名） */
  name: string
  columns: LiveReportColumn[]
  rows: Record<string, string>[]
}

/** TTS 合成参数。engine=volc 走豆包 3.0（需 apiKey），否则走 Edge 免费端点 */
export interface TtsSpeakOptions {
  text: string
  engine?: 'edge' | 'volc'
  apiKey?: string
  volcVoice?: string
  emotion?: string
  voice?: string
  rate?: string
  volume?: string
  pitch?: string
}

/** 虚拟声卡安装包的下载进度 */
export interface VirtualAudioDriverProgress {
  id: VirtualAudioDriverId
  /** 已下载字节 */
  transferred: number
  /** 总字节；服务器没给 Content-Length 时用目录里的官方体积兜底，仍未知则为 0 */
  total: number
  /** 0~100，total 未知时为 0 */
  percent: number
  /** 字节/秒，用于显示速度 */
  bytesPerSecond: number
}

export interface VirtualAudioDriverResult {
  id: VirtualAudioDriverId
  ok: boolean
  /** 落地路径（成功时） */
  path?: string
  /** 之前已经下过、直接复用的 */
  reused?: boolean
  /** 安装包是否已自动打开（macOS 的 pkg 会自动弹安装器；Windows 的 zip 只定位文件） */
  launched?: boolean
  error?: string
}

/** 声音复刻训练/查询的返回结果（错误也走返回值，不抛异常，方便界面直接显示） */
export interface VoiceCloneResult {
  ok: boolean
  /** 复刻出来的 speaker_id（成功后可直接当 volcVoice 用） */
  speakerId?: string
  /** 服务端状态码：2 Success / 4 Active 都能合成；1 训练中；3 失败 */
  status?: number
  /** 剩余训练次数（服务端有返回时） */
  availableTrainingTimes?: number
  /** 试听音频地址（服务端返回时，1 小时有效） */
  demoAudio?: string
  /** 人话错误提示 */
  error?: string
}

export interface VoiceCloneTrainOptions {
  apiKey: string
  /** 音频文件的 base64（不含 data: 前缀） */
  audioBase64: string
  /** 音频格式，pcm/m4a 必传；wav/mp3/ogg/aac 可选 */
  audioFormat?: string
  mode: VoiceCloneMode
  /** 预付费：控制台买的 S_ 开头音色 ID；后付费：自定义的音色代号 */
  speakerId: string
  /** 可选：让服务对比音频和这段文本，差异过大会报 WER 错误 */
  text?: string
  /** 可选试听文本，4~300 字 */
  demoText?: string
  language?: number
}

/** 抓取商品链接时的参数；AI 配置复用 AI 回复那一套 */
export interface ProductScrapeOptions {
  url: string
  provider: string
  model: string
  apiKey: string
  customBaseURL?: string
  /** 已登录平台的 storageState（JSON 字符串），抓需要登录的商品页时用 */
  storageState?: string
}

export interface IpcChannels {
  // LiveControl
  [IPC_CHANNELS.tasks.liveControl.connect]: (params: {
    chromePath?: string
    headless?: boolean
    storageState?: string
    platform: LiveControlPlatform
    account: Account
  }) => boolean
  [IPC_CHANNELS.tasks.liveControl.disconnect]: (accountId: string) => boolean
  /**
   * @param resumableTaskTypes 断线瞬间仍在运行、值得重连后恢复的任务类型
   * （'auto-comment' / 'auto-popup' / 'comment-listener' / 'open-price'）
   */
  [IPC_CHANNELS.tasks.liveControl.disconnectedEvent]: (
    id: string,
    resumableTaskTypes: string[],
  ) => void
  [IPC_CHANNELS.tasks.liveControl.notifyAccountName]: (
    params:
      | {
          ok: true
          accountId: string
          accountName: string | null
        }
      | { ok: false },
  ) => void

  // AutoMessage
  [IPC_CHANNELS.tasks.autoMessage.start]: (accountId: string, config: AutoCommentConfig) => boolean
  [IPC_CHANNELS.tasks.autoMessage.stop]: (accountId: string) => boolean
  [IPC_CHANNELS.tasks.autoMessage.stoppedEvent]: (id: string) => void
  [IPC_CHANNELS.tasks.autoMessage.sendBatchMessages]: (
    accountId: string,
    messages: string[],
    count: number,
  ) => boolean
  [IPC_CHANNELS.tasks.autoMessage.updateConfig]: (
    accountId: string,
    config: Parital<AutoCommentConfig>,
  ) => void
  [IPC_CHANNELS.tasks.autoMessage.startOpenPriceWatcher]: (
    accountId: string,
    messages: { content: string; pinTop: boolean }[],
  ) => boolean
  [IPC_CHANNELS.tasks.autoMessage.stopOpenPriceWatcher]: (accountId: string) => void
  [IPC_CHANNELS.tasks.autoMessage.updateOpenPriceMessages]: (
    accountId: string,
    messages: { content: string; pinTop: boolean }[],
  ) => void
  [IPC_CHANNELS.tasks.autoMessage.getOpenPriceWatcherStatus]: (accountId: string) => boolean
  [IPC_CHANNELS.tasks.autoMessage.openPriceWarmupTriggered]: (accountId: string) => void
  /** 开价监听失效（脚本丢失且自愈失败） */
  [IPC_CHANNELS.tasks.autoMessage.openPriceWatcherLost]: (accountId: string) => void
  /** 开价监听已自动恢复 */
  [IPC_CHANNELS.tasks.autoMessage.openPriceWatcherRestored]: (accountId: string) => void
  [IPC_CHANNELS.tasks.autoMessage.sendOpenPriceMessages]: (
    accountId: string,
    messages: { content: string; pinTop: boolean }[],
  ) => boolean

  // AutoPopup
  [IPC_CHANNELS.tasks.autoPopUp.start]: (accountId: string, config: AutoPopupConfig) => boolean
  [IPC_CHANNELS.tasks.autoPopUp.stop]: (accountId: string) => boolean
  [IPC_CHANNELS.tasks.autoPopUp.stoppedEvent]: (id: string) => void
  [IPC_CHANNELS.tasks.autoPopUp.updateConfig]: (
    accountId: string,
    config: Parital<AutoPopupConfig>,
  ) => void
  [IPC_CHANNELS.tasks.autoPopUp.registerShortcuts]: (
    accountId: string,
    shortcuts: { accelerator: string; goodsIds: number[] }[],
  ) => void
  [IPC_CHANNELS.tasks.autoPopUp.unregisterShortcuts]: () => void

  // AutoReply
  [IPC_CHANNELS.tasks.autoReply.startCommentListener]: (
    accountId: string,
    config: CommentListenerConfig,
  ) => boolean
  [IPC_CHANNELS.tasks.autoReply.stopCommentListener]: (accountId: string) => void
  [IPC_CHANNELS.tasks.autoReply.sendReply]: (
    accountId: string,
    replyContent: string,
    replyTo?: ReplyTarget,
  ) => void
  [IPC_CHANNELS.tasks.autoReply.listenerStopped]: (accountId: string) => void
  [IPC_CHANNELS.tasks.autoReply.showComment]: (data: {
    comment: LiveMessage
    accountId: string
  }) => void

  // TTS 语音播报：返回 base64 数据 URL，播放交给渲染层
  [IPC_CHANNELS.tasks.tts.speak]: (options: TtsSpeakOptions) => string
  [IPC_CHANNELS.tasks.tts.preview]: (options: TtsSpeakOptions) => string
  /** 注册全局静音/暂停快捷键，返回是否全部注册成功 */
  [IPC_CHANNELS.tasks.tts.registerShortcuts]: () => boolean
  /** 主进程快捷键被按下时推送给渲染层 */
  [IPC_CHANNELS.tasks.tts.shortcutTriggered]: (action: 'toggleMute' | 'pause30') => void
  /** 下载虚拟声卡安装包；已存在且体积对得上就直接复用并打开 */
  [IPC_CHANNELS.tasks.tts.downloadDriver]: (id: VirtualAudioDriverId) => VirtualAudioDriverResult
  [IPC_CHANNELS.tasks.tts.cancelDriverDownload]: (id: VirtualAudioDriverId) => void
  [IPC_CHANNELS.tasks.tts.revealDriverFile]: (id: VirtualAudioDriverId) => void
  /** 主进程推送：下载进度 */
  [IPC_CHANNELS.tasks.tts.driverDownloadProgress]: (info: VirtualAudioDriverProgress) => void
  /** 主进程推送：下载结束 */
  [IPC_CHANNELS.tasks.tts.driverDownloadDone]: (result: VirtualAudioDriverResult) => void
  /** 上传音频训练复刻音色 */
  [IPC_CHANNELS.tasks.tts.cloneVoice]: (options: VoiceCloneTrainOptions) => VoiceCloneResult
  /** 查询复刻音色状态 */
  [IPC_CHANNELS.tasks.tts.queryClonedVoice]: (params: {
    apiKey: string
    speakerId: string
    mode: VoiceCloneMode
  }) => VoiceCloneResult

  // AIChat
  [IPC_CHANNELS.tasks.aiChat.normalChat]: (params: {
    messages: AIChatMessage[]
    provider: string
    model: string
    apiKey: string
    customBaseURL?: string
  }) => string | null
  [IPC_CHANNELS.tasks.aiChat.testApiKey]: (params: {
    apiKey: string
    provider: string
    customBaseURL?: string
  }) => { success: boolean; models?: string[]; error?: string }
  [IPC_CHANNELS.tasks.aiChat.chat]: (params: {
    messages: AIChatMessage[]
    provider: string
    model: string
    apiKey: string
    customBaseURL?: string
  }) => void
  [IPC_CHANNELS.tasks.aiChat.stream]: (
    data:
      | {
          chunk: string
          type: 'content' | 'reasoning'
        }
      | { done: boolean },
  ) => void
  [IPC_CHANNELS.tasks.aiChat.error]: (data: { error: string }) => void

  // 视频号上墙
  [IPC_CHANNELS.tasks.pinComment]: (params: { accountId: string; content: string }) => void

  // 一键发红包
  [IPC_CHANNELS.tasks.redPacket.send]: (accountId: string, duration: string) => boolean

  // Updater
  [IPC_CHANNELS.updater.checkUpdate]: () => Promise<
    { latestVersion: string; currentVersion: string; releaseNote?: string } | undefined
  >
  [IPC_CHANNELS.updater.startDownload]: (source: string) => void
  [IPC_CHANNELS.updater.quitAndInstall]: () => void
  [IPC_CHANNELS.updater.updateAvailable]: (info: VersionInfo) => void
  [IPC_CHANNELS.updater.updateError]: (error: ErrorType) => void
  [IPC_CHANNELS.updater.downloadProgress]: (progress: ProgressInfo) => void
  [IPC_CHANNELS.updater.updateDownloaded]: (event?: UpdateDownloadedEvent) => void

  // Chrome
  [IPC_CHANNELS.chrome.selectPath]: () => string | null
  [IPC_CHANNELS.chrome.getPath]: (edge?: boolean) => string | null
  [IPC_CHANNELS.chrome.toggleDevTools]: () => void
  [IPC_CHANNELS.chrome.setPath]: (path: string) => void
  [IPC_CHANNELS.chrome.saveState]: (accountId: string, state: string) => void

  // App
  [IPC_CHANNELS.app.openLogFolder]: () => void
  [IPC_CHANNELS.app.openExternal]: (url: string) => void
  [IPC_CHANNELS.app.notifyUpdate]: (arg: {
    currentVersion: string
    latestVersion: string
    releaseNote?: string
  }) => void
  [IPC_CHANNELS.app.getProviders]: () => Record<string, ProviderInfo>
  [IPC_CHANNELS.app.providersUpdated]: (providers: Record<string, ProviderInfo>) => void
  [IPC_CHANNELS.app.writeLog]: (params: {
    level: 'info' | 'warn' | 'error' | 'success' | 'debug'
    message: string
    scope?: string
  }) => void
  /** 设置应用外观主题（同步系统标题栏明暗） */
  [IPC_CHANNELS.app.setTheme]: (theme: 'light' | 'dark' | 'system') => void
  /** 返回运行时真实版本号（asar 内 package.json） */
  [IPC_CHANNELS.app.getVersion]: () => string

  [IPC_CHANNELS.account.switch]: (params: { account: Account }) => void

  // 抖音直播数据大屏
  [IPC_CHANNELS.dashboard.getSnapshot]: () => DashboardSnapshot | null
  [IPC_CHANNELS.dashboard.refresh]: () => DashboardSnapshot | null
  [IPC_CHANNELS.dashboard.setConfig]: (
    config: Partial<DouyinDashboardConfig>,
  ) => DouyinDashboardConfig
  [IPC_CHANNELS.dashboard.getConfig]: () => DouyinDashboardConfig
  [IPC_CHANNELS.dashboard.updated]: (snapshot: DashboardSnapshot) => void

  // 直播日报（视觉识别 + 本地 Excel 导出）
  [IPC_CHANNELS.dataEntry.recognize]: (params: {
    images: { path?: string; base64?: string }[]
    config: { provider: string; model: string; apiKey: string; customBaseURL?: string }
    columns?: LiveReportColumn[]
    /** 本次识别的任务 id，暂停时用它定位 */
    runId?: string
    /** 页面「纠正记忆」里的规则，逐条追加到提示词 */
    extraInstructions?: string[]
  }) => {
    values: Record<string, string>
    lowConfidence: string[]
    /** 是否被「暂停识别」提前结束 */
    paused?: boolean
    /** 已完整识别完的图片在入参 images 中的下标 */
    processedImageIndexes?: number[]
  }
  [IPC_CHANNELS.dataEntry.pauseRecognize]: (params: { runId?: string }) => boolean
  [IPC_CHANNELS.dataEntry.selectOutputPath]: () => string | null
  [IPC_CHANNELS.dataEntry.exportExcel]: (params: {
    values?: Record<string, string>
    rows?: Record<string, string>[]
    outputPath: string
    columns?: LiveReportColumn[]
  }) => string
  [IPC_CHANNELS.dataEntry.importColumnHeaders]: () => Promise<string[] | null>
  [IPC_CHANNELS.dataEntry.generateTemplate]: (params: {
    outputPath: string
    columns?: LiveReportColumn[]
  }) => string
  [IPC_CHANNELS.dataEntry.getColumns]: () => LiveReportColumn[]
  [IPC_CHANNELS.dataEntry.saveColumns]: (columns: LiveReportColumn[]) => void
  // 表单数据持久化
  [IPC_CHANNELS.dataEntry.getRows]: () => DataEntrySavedState | null
  [IPC_CHANNELS.dataEntry.saveRows]: (state: DataEntrySavedState) => void
  // 板块列表 / 板块名（主进程存档，防止强退/重装后回退）
  [IPC_CHANNELS.dataEntry.getSections]: () => DataEntrySectionsState
  [IPC_CHANNELS.dataEntry.saveSections]: (
    state: Partial<DataEntrySectionsState>,
  ) => DataEntrySectionsState
  // 截图存档（下次打开还在）
  [IPC_CHANNELS.dataEntry.getImages]: () => Record<
    string,
    { id: string; url: string; name: string; recognized?: boolean }[]
  >
  [IPC_CHANNELS.dataEntry.saveImages]: (
    data: Record<string, { id: string; url: string; name: string; recognized?: boolean }[]>,
  ) => void
  // 日报总表（所有板块汇总成一张表）
  [IPC_CHANNELS.dataEntry.getLedger]: () => LedgerRecord[]
  [IPC_CHANNELS.dataEntry.upsertLedger]: (records: LedgerRecord[]) => LedgerRecord[]
  [IPC_CHANNELS.dataEntry.saveLedger]: (records: LedgerRecord[]) => LedgerRecord[]
  [IPC_CHANNELS.dataEntry.exportLedger]: (params: {
    sheets: LedgerSheetPayload[]
    outputPath: string
  }) => string
  // 实时同步到本机表格（xlsx）
  [IPC_CHANNELS.dataEntry.getLedgerSync]: () => LedgerSyncConfig
  [IPC_CHANNELS.dataEntry.setLedgerSync]: (config: LedgerSyncConfig) => LedgerSyncConfig
  /** 弹系统保存框选目标文件；用户取消返回 null */
  [IPC_CHANNELS.dataEntry.chooseLedgerSyncPath]: () => string | null
  [IPC_CHANNELS.dataEntry.syncLedgerXlsx]: (params: {
    sheets: LedgerSheetPayload[]
    outputPath: string
    /** 只更新传进来的工作表，文件里其它工作表原样保留 */
    incremental?: boolean
  }) => string

  // 配置迁移（账号配置导出 / 导入）
  [IPC_CHANNELS.configTransfer.exportFile]: (payload: unknown) => string | null
  [IPC_CHANNELS.configTransfer.importFile]: () => unknown

  // 商品库
  /** 上传尺码表图片，返回可追加到商品规格的条目 */
  [IPC_CHANNELS.products.recognizeSizeChart]: (options: {
    imageBase64: string
    provider: string
    model: string
    apiKey: string
    customBaseURL?: string
  }) => { ok: boolean; specs?: string[]; error?: string }
  [IPC_CHANNELS.products.scrape]: (options: ProductScrapeOptions) => {
    ok: boolean
    url: string
    title?: string
    price?: string
    specs?: string[]
    note?: string
    rawText?: string
    error?: string
  }
  // 商品库按账号隔离，所有读写都带 accountId
  [IPC_CHANNELS.products.getLibrary]: (accountId: string) => ProductLibrary
  [IPC_CHANNELS.products.saveLibrary]: (
    accountId: string,
    library: ProductLibrary,
  ) => ProductLibrary
  [IPC_CHANNELS.products.add]: (accountId: string, product: ProductInfo) => ProductLibrary
  [IPC_CHANNELS.products.remove]: (accountId: string, id: string) => ProductLibrary

  // 小红书秒杀
  /** 打开千帆秒杀创建页（有头窗口），提交时把持续时长改写成指定天数 */
  [IPC_CHANNELS.seckill.openCreate]: (options: {
    accountId: string
    storageState: string
    durationDays: number
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  /** 关闭秒杀窗口 */
  [IPC_CHANNELS.seckill.close]: () => Promise<void>
  /** 查询窗口状态与最近一次改写结果 */
  [IPC_CHANNELS.seckill.getState]: () => Promise<{
    open: boolean
    durationDays: number
    lastResult: string
  }>

  // Log
  [IPC_CHANNELS.log]: (message: LogMessage) => void
}

export interface ElectronAPI {
  /** 当前平台（'darwin' | 'win32' …）。渲染层据此决定显示 Mac 还是 Windows 的虚拟声卡 */
  platform: NodeJS.Platform
  ipcRenderer: {
    invoke: <Channel extends keyof IpcChannels>(
      channel: Channel,
      ...args: Parameters<IpcChannels[Channel]>
    ) => ReturnType<IpcChannels[Channel]> extends Promise<infer _U>
      ? ReturnType<IpcChannels[Channel]>
      : Promise<ReturnType<IpcChannels[Channel]>>

    send: <Channel extends keyof IpcChannels>(
      channel: Channel,
      ...args: Parameters<IpcChannels[Channel]>
    ) => void

    on: <Channel extends keyof IpcChannels>(
      channel: Channel,
      listener: (...args: Parameters<IpcChannels[Channel]>) => void,
    ) => () => void
  }
}
