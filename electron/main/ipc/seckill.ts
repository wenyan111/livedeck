import { IPC_CHANNELS } from 'shared/ipcChannels'
import { xhsSeckillService } from '#/services/XhsSeckillService'
import { typedIpcMainHandle } from '#/utils/ipc'

export function setupSeckillIpcHandlers(): void {
  typedIpcMainHandle(IPC_CHANNELS.seckill.openCreate, async (_event, options) => {
    return xhsSeckillService.openCreate(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.seckill.close, async () => {
    await xhsSeckillService.close()
  })
  typedIpcMainHandle(IPC_CHANNELS.seckill.getState, async () => {
    return xhsSeckillService.getState()
  })
}
