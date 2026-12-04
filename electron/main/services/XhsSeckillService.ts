/**
 * 小红书秒杀：打开千帆「直播间秒杀」创建页，用户自己选商品、填秒杀价和库存，
 * 点提交时把请求体里的 duration 改成指定天数（默认 200 天）。
 *
 * 为什么这么做：
 * - 千帆原生页面「持续时长」下拉最多只有 48 小时，选不到更长的；
 * - 但前端的 duration 校验器没有上限，真正的创建请求走
 *   `POST /api/edith/long_task/task/submit`，body 里只有 duration（单位：秒），
 *   没有 startTime/endTime，服务端按 now_start + duration 自己算结束时间；
 * - 所以在浏览器里拦住这条请求、把 duration 改掉再放行即可，签名由页面自己生成，
 *   不需要我们复刻 X-S-Common。
 *
 * 实测（2026-12-03）：duration=17280000（200 天）创建成功，活动真实生效 200 天。
 * 注意：提交响应可能是 500 workflow timeout，但长任务在后台仍会成功，
 * 不能只看响应码，要以千帆活动列表为准。
 */
import type { Browser, BrowserContext, Page } from 'playwright'
import { chromium } from 'playwright'
import { createLogger } from '#/logger'
import type { StorageState } from '#/managers/BrowserSessionManager'
import { findChromium } from '#/utils/checkChrome'

const logger = createLogger('小红书秒杀')

const CREATE_URL = 'https://ark.xiaohongshu.com/app-promotion/live-seckill/form?action=create'
/** 秒杀创建走的长任务接口 */
const SUBMIT_PATTERN = '**/api/edith/long_task/task/submit'
/** 秒杀的 promotion_type */
const SECKILL_PROMOTION_TYPE = 300
/** 天数上限做个兜底，避免填出离谱的值把时间戳算爆 */
const MAX_DAYS = 3650

interface OpenOptions {
  accountId: string
  storageState: string
  durationDays: number
}

interface SeckillSession {
  browser: Browser
  context: BrowserContext
  page: Page
}

class XhsSeckillService {
  private session: SeckillSession | null = null
  private durationDays = 200
  private lastResult = ''
  /** 防止重复点「打开」时开出多个窗口 */
  private opening = false

  public async openCreate(
    options: OpenOptions,
  ): Promise<{ ok: boolean; message?: string; error?: string }> {
    if (this.opening) {
      return { ok: false, error: '窗口正在打开，请稍候' }
    }
    this.opening = true
    try {
      const days = Math.floor(Number(options.durationDays))
      if (!Number.isFinite(days) || days <= 0) {
        return { ok: false, error: '持续天数必须是大于 0 的整数' }
      }
      if (days > MAX_DAYS) {
        return { ok: false, error: `持续天数不能超过 ${MAX_DAYS} 天` }
      }
      if (!options.storageState?.trim()) {
        return {
          ok: false,
          error: '当前账号还没有小红书登录态，请先到「中控台管理」连接一次小红书千帆',
        }
      }

      await this.close()

      let storageState: StorageState
      try {
        storageState = JSON.parse(options.storageState) as StorageState
      } catch {
        return { ok: false, error: '登录态解析失败，请重新连接小红书千帆' }
      }

      const seconds = days * 24 * 3600

      // ⚠️ 这里**不能**用 browserManager：它全局挂了 stealth 反检测插件。
      // 实测（2026-12-04）stealth 会让千帆的微前端 chunk 请求失败：
      //   application 'single-spa-promotionark' died in status BOOTSTRAPPING:
      //   Loading chunk 1014 failed. (missing: fe-static.xhscdn.com/...)
      // 页面就一直停在加载动画。原生 Playwright + 系统 Chrome 不带 stealth 可以正常渲染。
      const executablePath = await findChromium()
      const browser = await chromium.launch({
        headless: false,
        executablePath,
        args: ['--disable-blink-features=AutomationControlled'],
      })
      const context = await browser.newContext({ viewport: null, storageState })
      const page = await context.newPage()
      const session: SeckillSession = { browser, context, page }
      this.session = session

      // 让页面认为自己始终可见、被聚焦，避免 SPA 在后台暂停
      try {
        const cdp = await context.newCDPSession(page)
        await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {})
        await cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {})
      } catch {
        // 拿不到 CDP 就算了，不影响主流程
      }
      this.durationDays = days
      this.lastResult = ''

      // 拦截创建请求：只改 duration，其它字段原样放行
      await session.page.route(SUBMIT_PATTERN, async route => {
        try {
          const request = route.request()
          const raw = request.postData()
          if (!raw) {
            await route.continue()
            return
          }
          const body = JSON.parse(raw) as {
            input?: { extra?: { promotion_type?: number; duration?: number } }
          }
          const extra = body?.input?.extra
          // 只处理秒杀任务，其它营销任务不碰
          if (!extra || extra.promotion_type !== SECKILL_PROMOTION_TYPE) {
            await route.continue()
            return
          }

          const original = extra.duration
          extra.duration = seconds
          logger.info(`改写持续时长：${original} 秒 → ${seconds} 秒（${days} 天）`)

          const response = await route.fetch({ postData: JSON.stringify(body) })
          const text = await response.text()
          this.lastResult = `已提交：${original} → ${seconds} 秒（${days} 天），响应 ${response.status()}`
          logger.info(this.lastResult)
          await route.fulfill({ response, body: text })
        } catch (error) {
          // 拦截失败就按原请求放行，不要让用户的提交卡住
          logger.warn('改写秒杀请求失败，按原请求放行', error)
          await route.continue().catch(() => undefined)
        }
      })

      session.browser.on('disconnected', () => {
        if (this.session === session) {
          this.session = null
          logger.info('秒杀窗口已关闭')
        }
      })

      // 把窗口拉到最前面，避免被 LiveDeck 主窗口遮挡
      await session.page.bringToFront().catch(() => undefined)

      await session.page.goto(CREATE_URL, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      logger.info(`已打开千帆秒杀创建页，提交时自动改为 ${days} 天`)

      // 不阻塞返回：页面是微前端，渲染还要几秒。后台盯一下，失败就刷新重试一次，
      // 但不要把「打开窗口」这个动作卡在这里。
      void (async () => {
        const rendered = () =>
          session.page
            .waitForFunction(() => /直播间秒杀|活动名称|持续时长/.test(document.body.innerText), {
              timeout: 30_000,
            })
            .then(() => true)
            .catch(() => false)

        if (await rendered()) {
          logger.info('秒杀创建页已渲染完成')
          return
        }
        logger.warn('秒杀创建页 30 秒内未渲染，刷新重试')
        await session.page
          .reload({ waitUntil: 'domcontentloaded', timeout: 30_000 })
          .catch(() => undefined)
        if (await rendered()) {
          logger.info('刷新后秒杀创建页渲染完成')
        } else {
          logger.warn('刷新后仍未渲染，可能是网络或风控问题')
        }
      })()

      return {
        ok: true,
        message: `已打开创建页。选好商品、填好价格和库存后点提交，会自动改成 ${days} 天`,
      }
    } catch (error) {
      logger.error('打开秒杀创建页失败', error)
      await this.close()
      return { ok: false, error: (error as Error).message || '打开创建页失败' }
    } finally {
      this.opening = false
    }
  }

  public async close(): Promise<void> {
    const session = this.session
    this.session = null
    if (!session) return
    try {
      await session.browser.close()
    } catch {
      // 用户已经手动关掉窗口时会抛错，忽略
    }
  }

  public getState(): { open: boolean; durationDays: number; lastResult: string } {
    return {
      open: Boolean(this.session),
      durationDays: this.durationDays,
      lastResult: this.lastResult,
    }
  }
}

export const xhsSeckillService = new XhsSeckillService()
