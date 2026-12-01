import { IPC_CHANNELS } from 'shared/ipcChannels'
import { ProductLibraryService } from '#/services/ProductLibraryService'
import { productScrapeService } from '#/services/ProductScrapeService'
import { typedIpcMainHandle } from '#/utils/ipc'

const library = new ProductLibraryService()

export function setupProductIpcHandlers(): void {
  typedIpcMainHandle(IPC_CHANNELS.products.scrape, async (_event, options) => {
    return productScrapeService.scrape(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.recognizeSizeChart, async (_event, options) => {
    return productScrapeService.recognizeSizeChart(options)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.getLibrary, async () => {
    return library.load()
  })
  typedIpcMainHandle(IPC_CHANNELS.products.saveLibrary, async (_event, next) => {
    return library.save(next)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.add, async (_event, product) => {
    return library.add(product)
  })
  typedIpcMainHandle(IPC_CHANNELS.products.remove, async (_event, id) => {
    return library.remove(id)
  })
}
