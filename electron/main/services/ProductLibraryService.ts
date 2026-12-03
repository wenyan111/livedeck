import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import {
  EMPTY_PRODUCT_LIBRARY,
  isLegacyProductLibrary,
  normalizeAccountKey,
  normalizeProductLibrary,
  normalizeProductLibraryStore,
  type ProductInfo,
  type ProductLibrary,
  type ProductLibraryStore,
} from 'shared/productInfo'
import { createLogger } from '#/logger'

const FILE_NAME = 'productLibrary.json'

/**
 * 商品库主进程存档。强杀不丢，和板块/总表用同一套「写临时文件再 rename」模式。
 *
 * 12-03 起**按账号分片**：不同账号在卖不同货，共用一份会出现「A 号店铺的 3 号链接
 * 跑到 B 号店铺去答」这种串台，AI 的回答就成了错的。
 * 磁盘结构：`{ version: 2, libraries: { [accountId]: { products: [...] } } }`
 *
 * 旧版（v1，顶层直接 `{ products }`）升级时认领给「第一个读它的账号」，
 * 只迁移一次并立即落盘，之后各账号互不可见。
 */
export class ProductLibraryService {
  private logger = createLogger('商品库')
  private filePath: string
  private writing: Promise<unknown> = Promise.resolve()

  constructor() {
    this.filePath = path.join(app.getPath('userData'), FILE_NAME)
  }

  /** 读整个存档；顺手把 v1 旧结构迁移成 v2（迁移需要知道认领给哪个账号） */
  private async readStore(accountId?: string): Promise<ProductLibraryStore> {
    let raw: unknown
    try {
      raw = JSON.parse(await fs.readFile(this.filePath, 'utf-8'))
    } catch {
      return { version: 2, libraries: {} }
    }

    if (isLegacyProductLibrary(raw)) {
      const legacy = normalizeProductLibrary(raw as Partial<ProductLibrary>)
      const store: ProductLibraryStore = { version: 2, libraries: {} }
      if (legacy.products.length) {
        // 有账号就认领给当前账号；没有就先挂在一个明确的 legacy 槽位，等下次带账号读取时再认领
        store.libraries[normalizeAccountKey(accountId)] = legacy
        if (accountId) {
          await this.writeStore(store)
          this.logger.info(
            `旧版商品库（${legacy.products.length} 个商品）已迁移到账号 ${normalizeAccountKey(accountId)}，之后各账号独立`,
          )
        }
      }
      return store
    }

    return normalizeProductLibraryStore(raw)
  }

  private async writeStore(store: ProductLibraryStore): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true })
    const tmp = `${this.filePath}.tmp`
    await fs.writeFile(tmp, JSON.stringify(store, null, 2), 'utf-8')
    await fs.rename(tmp, this.filePath)
  }

  /** 读某个账号的商品库；没有就是空库，不会拿到别人的 */
  async load(accountId: string): Promise<ProductLibrary> {
    const key = normalizeAccountKey(accountId)
    try {
      const store = await this.readStore(accountId)
      return store.libraries[key] ?? { products: [] }
    } catch (error) {
      this.logger.error(`商品库读取失败：${error instanceof Error ? error.message : String(error)}`)
      return { products: [] }
    }
  }

  /** 覆盖某个账号的商品库（串行写，避免并发 rename 打架） */
  async save(accountId: string, library: Partial<ProductLibrary>): Promise<ProductLibrary> {
    const key = normalizeAccountKey(accountId)
    const next = normalizeProductLibrary(library)
    const job = this.writing.then(async () => {
      try {
        const store = await this.readStore(accountId)
        store.libraries[key] = next
        await this.writeStore(store)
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

  async add(accountId: string, product: ProductInfo): Promise<ProductLibrary> {
    const current = await this.load(accountId)
    return this.save(accountId, {
      products: [product, ...current.products.filter(p => p.id !== product.id)],
    })
  }

  async remove(accountId: string, id: string): Promise<ProductLibrary> {
    const current = await this.load(accountId)
    return this.save(accountId, { products: current.products.filter(p => p.id !== id) })
  }

  /**
   * 清空某个账号的商品库（删账号/换店铺时用）。
   * 只删这一个账号的分片，不动别人的。
   */
  async clear(accountId: string): Promise<ProductLibrary> {
    return this.save(accountId, EMPTY_PRODUCT_LIBRARY)
  }
}

export const productLibraryService = new ProductLibraryService()
