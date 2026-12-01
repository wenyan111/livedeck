import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { normalizeProductLibrary, type ProductInfo, type ProductLibrary } from 'shared/productInfo'
import { createLogger } from '#/logger'

const FILE_NAME = 'productLibrary.json'

/**
 * 商品库主进程存档。强杀不丢，和板块/总表用同一套「写临时文件再 rename」模式。
 * 这里没有按账号分片：客户往往几个平台卖同一批货，共用一份更省事；
 * 每个商品可以单独 enabled，临时不用就关掉而不是删。
 */
export class ProductLibraryService {
  private logger = createLogger('商品库')
  private filePath: string
  private writing: Promise<unknown> = Promise.resolve()

  constructor() {
    this.filePath = path.join(app.getPath('userData'), FILE_NAME)
  }

  async load(): Promise<ProductLibrary> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8')
      return normalizeProductLibrary(JSON.parse(raw) as Partial<ProductLibrary>)
    } catch {
      return { products: [] }
    }
  }

  async save(library: Partial<ProductLibrary>): Promise<ProductLibrary> {
    const next = normalizeProductLibrary(library)
    const job = this.writing.then(async () => {
      try {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true })
        const tmp = `${this.filePath}.tmp`
        await fs.writeFile(tmp, JSON.stringify(next, null, 2), 'utf-8')
        await fs.rename(tmp, this.filePath)
      } catch (error) {
        this.logger.error(
          `商品库保存失败：${error instanceof Error ? error.message : String(error)}`,
        )
        throw error
      }
      return next
    })
    this.writing = job.catch(() => undefined)
    return await job
  }

  async add(product: ProductInfo): Promise<ProductLibrary> {
    const current = await this.load()
    return this.save({ products: [product, ...current.products.filter(p => p.id !== product.id)] })
  }

  async remove(id: string): Promise<ProductLibrary> {
    const current = await this.load()
    return this.save({ products: current.products.filter(p => p.id !== id) })
  }
}

export const productLibraryService = new ProductLibraryService()
