export const IPC_CHANNELS = {
  tasks: {
    liveControl: {
      connect: 'tasks:liveControl:connect',
      notifyAccountName: 'tasks:liveControl:notifyAccountName',
      disconnect: 'tasks:liveControl:disconnect',
      disconnectedEvent: 'tasks:liveControl:disconnectedEvent',
    },
    autoMessage: {
      start: 'tasks:autoMessage:start',
      stop: 'tasks:autoMessage:stop',
      stoppedEvent: 'tasks:autoMessage:stoppedEvent',
      updateConfig: 'tasks:autoMessage:updateConfig',
      sendBatchMessages: 'tasks:autoMessage:sendBatchMessages',
      startOpenPriceWatcher: 'tasks:autoMessage:startOpenPriceWatcher',
      stopOpenPriceWatcher: 'tasks:autoMessage:stopOpenPriceWatcher',
      updateOpenPriceMessages: 'tasks:autoMessage:updateOpenPriceMessages',
      getOpenPriceWatcherStatus: 'tasks:autoMessage:getOpenPriceWatcherStatus',
      openPriceWarmupTriggered: 'tasks:autoMessage:openPriceWarmupTriggered',
      /**
       * 开价监听失效：页面里的监听脚本已丢失（页面重载/卡死）且自愈失败。
       * 界面据此显示红点，避免继续假装「运行中」。
       */
      openPriceWatcherLost: 'tasks:autoMessage:openPriceWatcherLost',
      /** 开价监听恢复：脚本失效后已自动重新注入 */
      openPriceWatcherRestored: 'tasks:autoMessage:openPriceWatcherRestored',
      /** 跨平台联动：让指定账号直接发送开价话术（不启动监听） */
      sendOpenPriceMessages: 'tasks:autoMessage:sendOpenPriceMessages',
    },
    autoPopUp: {
      start: 'tasks:autoPopUp:start',
      stop: 'tasks:autoPopUp:stop',
      updateConfig: 'tasks:autoPopUp:updateConfig',
      stoppedEvent: 'tasks:autoPopUp:stoppedEvent',
      registerShortcuts: 'tasks:autoPopup:registerShortcut',
      unregisterShortcuts: 'tasks:autoPopup:unregisterShortcut',
    },
    aiChat: {
      chat: 'tasks:aiChat:chat',
      stream: 'tasks:aiChat:stream',
      error: 'tasks:aiChat:error',
      normalChat: 'tasks:aiChat:normalChat',
      testApiKey: 'tasks:aiChat:testApiKey',
    },
    autoReply: {
      startCommentListener: 'tasks:autoReply:startCommentListener',
      stopCommentListener: 'tasks:autoReply:stopCommentListener',
      listenerStopped: 'tasks:autoReply:listenerStopped',
      showComment: 'tasks:autoReply:showComment',
      startAutoReply: 'tasks:autoReply:startAutoReply',
      stopAutoReply: 'tasks:autoReply:stopAutoReply',
      replyGenerated: 'tasks:autoReply:replyGenerated',
      sendReply: 'tasks:autoReply:sendReply',
    },
    // 语音播报（AI 回复转语音）
    tts: {
      speak: 'tasks:tts:speak',
      preview: 'tasks:tts:preview',
      registerShortcuts: 'tasks:tts:registerShortcuts',
      shortcutTriggered: 'tasks:tts:shortcutTriggered',
      /** 下载虚拟声卡安装包（BlackHole / VB-CABLE）到「下载」目录，完成后弹出安装器 */
      downloadDriver: 'tasks:tts:downloadDriver',
      cancelDriverDownload: 'tasks:tts:cancelDriverDownload',
      /** 已经下过的话，重新在访达/资源管理器里定位到那个文件 */
      revealDriverFile: 'tasks:tts:revealDriverFile',
      /** 主进程推送：下载进度 */
      driverDownloadProgress: 'tasks:tts:driverDownloadProgress',
      /** 主进程推送：下载结束（成功或失败） */
      driverDownloadDone: 'tasks:tts:driverDownloadDone',
      /** 声音复刻：选一段音频上传训练，得到一个可当音色用的 speaker_id */
      cloneVoice: 'tasks:tts:cloneVoice',
      /** 查询复刻音色训练状态（2/4 = 可用） */
      queryClonedVoice: 'tasks:tts:queryClonedVoice',
    },
    // 视频号上墙
    pinComment: 'tasks:pinComment',
    // 一键发红包
    redPacket: {
      send: 'tasks:redPacket:send',
    },
  },
  config: {
    save: 'config:save',
    load: 'config:load',
  },
  chrome: {
    getPath: 'chrome:getPath',
    setPath: 'chrome:setPath',
    selectPath: 'chrome:selectPath',
    toggleDevTools: 'chrome:toggleDevTools',
    saveState: 'chrome:saveState',
  },
  updater: {
    checkUpdate: 'updater:checkUpdate',
    updateAvailable: 'updater:updateAvailable',
    startDownload: 'updater:startDownload',
    downloadProgress: 'updater:downloadProgress',
    updateError: 'updater:updateError',
    updateDownloaded: 'updater:updateDownloaded',
    quitAndInstall: 'updater:quitAndInstall',
  },
  account: {
    switch: 'account:switch',
  },
  // 抖音直播数据大屏
  dashboard: {
    /** 拉取最新快照（立即返回缓存，必要时触发刷新） */
    getSnapshot: 'dashboard:getSnapshot',
    /** 手动刷新 */
    refresh: 'dashboard:refresh',
    /** 更新接入配置（client_key/secret 等） */
    setConfig: 'dashboard:setConfig',
    /** 读取当前接入配置 */
    getConfig: 'dashboard:getConfig',
    /** 主进程主动推送：快照已更新 */
    updated: 'dashboard:updated',
  },
  // 直播日报（视觉识别 + 本地 Excel 导出）
  dataEntry: {
    recognize: 'dataEntry:recognize',
    /** 暂停正在进行的识别（在两次模型调用之间停下，已完成的结果照样返回） */
    pauseRecognize: 'dataEntry:pauseRecognize',
    selectOutputPath: 'dataEntry:selectOutputPath',
    exportExcel: 'dataEntry:exportExcel',
    generateTemplate: 'dataEntry:generateTemplate',
    /** 从外部 Excel/CSV 里读表头，一次性变成字段（用户 2026-11-06 要求） */
    importColumnHeaders: 'dataEntry:importColumnHeaders',
    getColumns: 'dataEntry:getColumns',
    saveColumns: 'dataEntry:saveColumns',
    // 表单数据持久化（防止 app 重启后已填数据丢失）
    getRows: 'dataEntry:getRows',
    saveRows: 'dataEntry:saveRows',
    // 板块列表 / 板块名（原来只在 localStorage，强退会回退，2026-11-07 起落主进程）
    getSections: 'dataEntry:getSections',
    saveSections: 'dataEntry:saveSections',
    // 截图存档（关掉软件再打开，上次拖进来的图还在）
    getImages: 'dataEntry:getImages',
    saveImages: 'dataEntry:saveImages',
    // 日报总表：所有板块的数据汇总成一张表，不用反复导出
    getLedger: 'dataEntry:getLedger',
    upsertLedger: 'dataEntry:upsertLedger',
    saveLedger: 'dataEntry:saveLedger',
    exportLedger: 'dataEntry:exportLedger',
    // 实时同步到本机 xlsx（总表一有变化就写进用户指定的表格文件）
    getLedgerSync: 'dataEntry:getLedgerSync',
    setLedgerSync: 'dataEntry:setLedgerSync',
    chooseLedgerSyncPath: 'dataEntry:chooseLedgerSyncPath',
    syncLedgerXlsx: 'dataEntry:syncLedgerXlsx',
  },
  // 配置迁移（导出/导入，换电脑时带走账号配置）
  configTransfer: {
    exportFile: 'configTransfer:exportFile',
    importFile: 'configTransfer:importFile',
  },
  // 商品库：贴商品链接自动抓取信息，供 AI 回复引用
  products: {
    scrape: 'products:scrape',
    /** 上传尺码表图片，AI 识别成规格条目 */
    recognizeSizeChart: 'products:recognizeSizeChart',
    getLibrary: 'products:getLibrary',
    saveLibrary: 'products:saveLibrary',
    add: 'products:add',
    remove: 'products:remove',
  },
  // 小红书秒杀：打开千帆创建页，用户自己填商品价格，提交时自动改写持续时长
  seckill: {
    openCreate: 'seckill:openCreate',
    close: 'seckill:close',
    getState: 'seckill:getState',
  },
  log: 'log',
  app: {
    openLogFolder: 'app:openLogFolder',
    notifyUpdate: 'app:notifyUpdate',
    openExternal: 'app:openExternal',
    getProviders: 'app:getProviders',
    providersUpdated: 'app:providersUpdated',
    writeLog: 'app:writeLog',
    setTheme: 'app:setTheme',
    getVersion: 'app:getVersion',
  },
} as const
