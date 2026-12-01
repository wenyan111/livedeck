import { Result } from '@praha/byethrow'
import { globalShortcut } from 'electron'
import { throttle } from 'lodash-es'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { createLogger } from '#/logger'
import { accountManager } from '#/managers/AccountManager'
import { typedIpcMainHandle } from '#/utils'

const TASK_NAME = '自动弹窗'
const TASK_TYPE = 'auto-popup'

/**
 * 只记自己注册过的快捷键，注销时逐个解绑。
 * 以前用 globalShortcut.unregisterAll()，会把语音播报的全局静音键一起清掉——
 * 别人加快捷键时必须互不干扰，不能用「全清」这种暴力做法。
 */
const registeredAccelerators = new Set<string>()

function unregisterOwnedShortcuts(): void {
  for (const accelerator of registeredAccelerators) {
    globalShortcut.unregister(accelerator)
  }
  registeredAccelerators.clear()
}

// IPC 处理程序
function setupIpcHandlers() {
  typedIpcMainHandle(IPC_CHANNELS.tasks.autoPopUp.start, async (_, accountId, config) => {
    return await Result.pipe(
      accountManager.getSession(accountId),
      Result.andThen(accountSession => accountSession.startTask({ type: TASK_TYPE, config })),
      Result.inspectError(error => {
        const logger = createLogger(`@${accountManager.getAccountName(accountId)}`).scope(TASK_NAME)
        logger.error('启动任务失败：', error)
      }),
      r => r.then(Result.isSuccess),
    )
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.autoPopUp.stop, async (_, accountId) => {
    return Result.pipe(
      accountManager.getSession(accountId),
      Result.inspect(accountSession => accountSession.stopTask(TASK_TYPE)),
      Result.inspectError(error => {
        const logger = createLogger(`@${accountManager.getAccountName(accountId)}`).scope(TASK_NAME)
        logger.error('停止任务失败：', error)
      }),
      r => Result.isSuccess(r),
    )
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.autoPopUp.updateConfig, async (_, accountId, newConfig) => {
    const logger = createLogger(`@${accountManager.getAccountName(accountId)}`).scope(TASK_NAME)
    Result.pipe(
      accountManager.getSession(accountId),
      Result.andThen(accountSession => accountSession.updateTaskConfig(TASK_TYPE, newConfig)),
      Result.inspect(_ => logger.info('更新配置成功')),
      Result.inspectError(error => logger.error('更新配置失败：', error)),
    )
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.autoPopUp.registerShortcuts, (_, accountId, shortcuts) => {
    const logger = createLogger(`@${accountManager.getAccountName(accountId)}`).scope('快捷键弹窗')
    // 先解绑自己上次注册的，避免换组后旧快捷键残留；别人的快捷键不动
    unregisterOwnedShortcuts()
    for (const sc of shortcuts) {
      const ok = globalShortcut.register(
        sc.accelerator,
        throttle(
          () => {
            Result.pipe(
              accountManager.getSession(accountId),
              Result.andThen(accountSession =>
                accountSession.updateTaskConfig(TASK_TYPE, {
                  goodsIds: sc.goodsIds,
                  goodsItems: [], // 清空单品循环配置，保证快捷键正常执行
                }),
              ),
              Result.inspect(_ => logger.info(`切换到商品组[${sc.goodsIds.join(',')}]`)),
              Result.inspectError(error => {
                logger.error('切换失败：', error)
              }),
            )
          },
          1000,
          { trailing: false },
        ),
      )
      if (ok) registeredAccelerators.add(sc.accelerator)
      else logger.warn(`快捷键注册失败（可能被其他软件占用）：${sc.accelerator}`)
    }
  })

  typedIpcMainHandle(IPC_CHANNELS.tasks.autoPopUp.unregisterShortcuts, () => {
    unregisterOwnedShortcuts()
  })
}

export function setupAutoPopUpIpcHandlers() {
  setupIpcHandlers()
}
