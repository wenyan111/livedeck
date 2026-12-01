/**
 * 商品库：主播在设置页贴商品链接，软件抓取页面信息 + AI 提取规格，存起来给 AI 回复用。
 * 客户场景（2026-11-30）：观众问材质/尺码/价格，关键词没配过时 AI 会瞎编，
 * 所以要把真实商品信息喂进 system prompt，让它「有据可依」。
 */

export interface ProductInfo {
  id: string
  /**
   * 直播间喊的「几号链接」。
   * 主播说「3号链接上车」，观众问「3号什么材质」，AI 得知道 3 号对应哪个商品。
   */
  linkNo?: number
  /** 原始商品链接 */
  url: string
  /** 商品名称 */
  title: string
  /** 价格（原文，可能是「¥99」或「99元起」） */
  price?: string
  /** 规格摘要：一行一条，如「材质：绵羊毛100%」「适用季节：冬季」 */
  specs: string[]
  /** 补充说明 / AI 提取到的其它信息 */
  note?: string
  /** 抓取时间 */
  createdAt: number
  /** 是否注入 AI 回复（可以暂时停用某个商品而不删） */
  enabled: boolean
}

export interface ProductLibrary {
  products: ProductInfo[]
}

export const EMPTY_PRODUCT_LIBRARY: ProductLibrary = { products: [] }

/**
 * 把「1」「1号」「#1」这类输入统一成正整数。
 * 用户手填的字段，脏数据很常见（输入框里可能有「3号链接」整句话），这里只认第一个数字。
 */
export function toLinkNo(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
  }
  if (typeof value !== 'string') return undefined
  const matched = value.match(/\d+/)
  if (!matched) return undefined
  const num = Number.parseInt(matched[0], 10)
  return Number.isFinite(num) && num > 0 ? num : undefined
}

/** 兼容旧数据：缺字段补默认值， Specification 变更不需要迁移 */
export function normalizeProductLibrary(
  input: Partial<ProductLibrary> | null | undefined,
): ProductLibrary {
  const products = Array.isArray(input?.products) ? input.products : []
  return {
    products: products
      .filter(p => p && typeof p === 'object' && typeof p.url === 'string')
      .map(p => ({
        id:
          typeof p.id === 'string'
            ? p.id
            : `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        linkNo: toLinkNo(p.linkNo),
        url: p.url,
        title: typeof p.title === 'string' ? p.title : p.url,
        price: typeof p.price === 'string' ? p.price : undefined,
        specs: Array.isArray(p.specs) ? p.specs.filter(s => typeof s === 'string') : [],
        note: typeof p.note === 'string' ? p.note : undefined,
        createdAt: typeof p.createdAt === 'number' ? p.createdAt : Date.now(),
        enabled: p.enabled !== false,
      })),
  }
}

/**
 * 商品信息拼进提示词的长度上限（字符）。
 * 商品多 + 规格长时全塞进去会把上下文挤爆，模型反而开始偷懒漏答，
 * 所以按编号顺序保留，超出部分明确告知「没列全」。
 */
const MAX_PRODUCTS_PROMPT = 12000

/**
 * 把商品库渲染成**外接**在配置词旁边的一段商品资料（不写进用户编辑的配置词文本）。
 *
 * 12-01 用户明确：商品信息是「外接到配置词」的，配置词只放回复规则，
 * 不要把这一大段商品资料混进那个输入框；AI 侧仍然能同时看到两边。
 */
export function formatProductsForPrompt(library: ProductLibrary | null | undefined): string {
  const products = (library?.products ?? []).filter(p => p && p.enabled !== false)
  if (!products.length) return ''
  // 按编号排序：主播喊号的顺序就是观众听到的顺序，没编号的排最后
  const ordered = [...products].sort(
    (a, b) => (toLinkNo(a.linkNo) ?? 999) - (toLinkNo(b.linkNo) ?? 999),
  )
  const blocks: string[] = []
  let used = 0
  let skipped = 0
  for (const [index, product] of ordered.entries()) {
    const linkNo = toLinkNo(product.linkNo)
    const head = `${linkNo ? `${linkNo}号链接` : '未编号链接'}：${product.title}${
      product.price ? `，${product.price}` : ''
    }`
    const details = (product.specs ?? []).map(spec => `  - ${spec}`)
    if (product.note) details.push(`  - 备注：${product.note}`)
    const block = [head, ...details].join('\n')
    // 按整块累加，不劈开单个商品；第一个商品再长也要留着，否则整段为空没意义
    if (used + block.length > MAX_PRODUCTS_PROMPT && blocks.length > 0) {
      skipped = ordered.length - index
      break
    }
    blocks.push(block)
    used += block.length
  }
  if (!blocks.length) return ''
  return (
    '\n\n【本店商品资料（系统提供，回答商品问题时以此为准，不要编造）】\n' +
    blocks.join('\n') +
    (skipped > 0
      ? `\n（还有 ${skipped} 个商品因篇幅没列出，问到就说「这个我帮您确认一下」。）`
      : '') +
    '\n观众问「几号链接」「2号链接什么材质」「这个链接多少钱」这类问题时，按上面标注的编号找到对应商品，直接用它的信息回答，不要反问观众是哪个商品；问的编号或商品不在上面，就说「这个我帮您确认一下」，不要自己编规格或价格。'
  )
}
