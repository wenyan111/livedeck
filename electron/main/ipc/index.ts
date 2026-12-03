import { setupAIChatIpcHandlers } from './aichat'
import { setupAppIpcHandlers } from './app'
import { setupAutoMessageIpcHandlers } from './autoMessage'
import { setupAutoPopUpIpcHandlers } from './autoPopUp'
import { setupBrowserIpcHandlers } from './browser'
import { setupAutoReplyIpcHandlers } from './commentListener'
import { setupConfigTransferIpcHandlers } from './configTransfer'
import { setupLiveControlIpcHandlers } from './connection'
import { setupDataEntryIpcHandlers } from './dataEntry'
import { setupDouyinDashboardIpcHandlers } from './douyinDashboard'
import { setupPinCommentIpcHandler } from './pinComment'
import { setupProductIpcHandlers } from './products'
import { setupRedPacketIpcHandlers } from './redPacket'
import { setupSeckillIpcHandlers } from './seckill'
import { setupTtsIpcHandlers } from './tts'
import { setupUpdateIpcHandlers } from './update'

setupLiveControlIpcHandlers()
setupAIChatIpcHandlers()
setupAutoPopUpIpcHandlers()
setupAutoReplyIpcHandlers()
setupAutoMessageIpcHandlers()
setupBrowserIpcHandlers()
setupAppIpcHandlers()
setupUpdateIpcHandlers()
setupPinCommentIpcHandler()
setupRedPacketIpcHandlers()
setupDouyinDashboardIpcHandlers()
setupDataEntryIpcHandlers()
setupConfigTransferIpcHandlers()
setupTtsIpcHandlers()
setupProductIpcHandlers()
setupSeckillIpcHandlers()
