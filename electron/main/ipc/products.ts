import { IPC_CHANNELS } from 'shared/ipcChannels'
import { ProductLibraryService } from '#/services/ProductLibraryService'
import { productScrapeService } from '#/services/ProductScrapeService'
import { typedIpcMainHandle } from '#/utils/ipc'

const library = new ProductLibraryService()

/**
 * 商品库按账号隔离：每个方法第一个参数都是 accountId（渲染层传当前账号）。
 * 不带账号的调用会落到 'default' 分片，不会串到别的账号上。
 */
export function setupProductIpcHandlers(): void {
  typedIpcMainHandle(IPC_CHANNELS.products.scrape, async (_event, options) => {
    return productScrapeService.scrape(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.recognizeSizeChart, async (_event, options) => {
    return productScrapeService.recognizeSizeChart(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.getLibrary, async (_event, accountId) => {
    return library.load(accountId)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.saveLibrary, async (_event, accountId, next) => {
    return library.save(accountId, next)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.add, async (_event, accountId, product) => {
    return library.add(accountId, product)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.remove, async (_event, accountId, id) => {
    return library.remove(accountId, id)
  })
}
