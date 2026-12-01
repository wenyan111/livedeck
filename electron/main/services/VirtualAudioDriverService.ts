import { existsSync, renameSync, rmSync, statSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { app, net, shell } from 'electron'
import type { VirtualAudioDriverProgress, VirtualAudioDriverResult } from 'shared/electron-api'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import {
  findDriver,
  type VirtualAudioDriver,
  type VirtualAudioDriverId,
} from 'shared/virtualAudioDrivers'
import { createLogger } from '#/logger'
import windowManager from '#/windowManager'

const logger = createLogger('TTS').scope('虚拟声卡')

/**
 * 进度推送节流：1.3MB 的文件几百毫秒就下完了，不节流会给 IPC 灌上千条消息。
 * 100ms 一次对进度条来说足够顺，肉眼看不出来。
 */
const PROGRESS_INTERVAL = 100

interface RunningDownload {
  controller: AbortController
}

/**
 * 虚拟声卡安装包的下载器。
 *
 * 只负责「下到本地 + 把安装器弹出来」，不做静默安装——装声卡驱动需要管理员密码，
 * 必须由用户在系统安装器里自己点。这样也避免了我们越权去动系统音频栈。
 */
class VirtualAudioDriverService {
  /** 同一时间一个驱动只跑一个下载，重复点击直接复用 */
  private readonly running = new Map<VirtualAudioDriverId, RunningDownload>()

  /** 目标路径：系统「下载」目录，用户装完想删也好找 */
  private destPath(driver: VirtualAudioDriver): string {
    return path.join(app.getPath('downloads'), driver.filename)
  }

  public isDownloading(id: VirtualAudioDriverId): boolean {
    return this.running.has(id)
  }

  public async download(id: VirtualAudioDriverId): Promise<VirtualAudioDriverResult> {
    const driver = findDriver(id)
    if (!driver) return { id, ok: false, error: '未知的驱动' }
    if (driver.platform !== process.platform) {
      return { id, ok: false, error: `这个驱动只适用于 ${driver.platform}` }
    }
    if (this.running.has(id)) {
      return { id, ok: false, error: '正在下载中，请稍候' }
    }

    const dest = this.destPath(driver)

    // 上次已经下过（体积对得上）就不再重复下载，直接把安装器弹出来
    if (existsSync(dest) && this.looksComplete(dest, driver)) {
      logger.info(`${driver.name} 安装包已存在，直接打开：${dest}`)
      await this.launch(dest)
      const result: VirtualAudioDriverResult = {
        id,
        ok: true,
        path: dest,
        reused: true,
        launched: true,
      }
      windowManager.send(IPC_CHANNELS.tasks.tts.driverDownloadDone, result)
      return result
    }

    const controller = new AbortController()
    this.running.set(id, { controller })

    const partPath = `${dest}.part`
    let transferred = 0
    let total = driver.bytes
    let lastSentAt = 0
    const startedAt = Date.now()

    const emitProgress = (force = false) => {
      const now = Date.now()
      if (!force && now - lastSentAt < PROGRESS_INTERVAL) return
      lastSentAt = now
      const seconds = Math.max((now - startedAt) / 1000, 0.001)
      const info: VirtualAudioDriverProgress = {
        id,
        transferred,
        total,
        percent: total > 0 ? Math.min(100, Math.round((transferred / total) * 100)) : 0,
        bytesPerSecond: Math.round(transferred / seconds),
      }
      windowManager.send(IPC_CHANNELS.tasks.tts.driverDownloadProgress, info)
    }

    try {
      logger.info(`开始下载 ${driver.name}：${driver.url}`)
      const response = await net.fetch(driver.url, { signal: controller.signal })
      if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）`)

      const contentLength = Number.parseInt(response.headers.get('Content-Length') ?? '0', 10)
      // 服务器给了就用真实的，没给就用目录里的官方体积兜底
      if (contentLength > 0) total = contentLength

      const reader = response.body?.getReader()
      if (!reader) throw new Error('取不到文件流')

      // 整块收完再落盘：这几个包最大 22MB，内存里放得下；
      // 换成流式写盘的话中途出错容易静默留下残包，得不偿失。
      const chunks: Buffer[] = []
      emitProgress(true)
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(Buffer.from(value))
        transferred += value.length
        emitProgress()
      }

      if (transferred === 0) throw new Error('下载到的文件是空的')

      await writeFile(partPath, Buffer.concat(chunks))
      if (existsSync(dest)) rmSync(dest, { force: true })
      renameSync(partPath, dest)
      emitProgress(true)
      logger.info(`${driver.name} 下载完成（${transferred} 字节）：${dest}`)

      await this.launch(dest)
      const result: VirtualAudioDriverResult = { id, ok: true, path: dest, launched: true }
      windowManager.send(IPC_CHANNELS.tasks.tts.driverDownloadDone, result)
      return result
    } catch (error) {
      if (existsSync(partPath)) rmSync(partPath, { force: true })
      const aborted = controller.signal.aborted
      const message = aborted
        ? '已取消下载'
        : error instanceof Error
          ? error.message
          : String(error)
      logger.warn(`${driver.name} 下载中断：${message}`)
      const result: VirtualAudioDriverResult = { id, ok: false, error: message }
      windowManager.send(IPC_CHANNELS.tasks.tts.driverDownloadDone, result)
      return result
    } finally {
      this.running.delete(id)
    }
  }

  public cancel(id: VirtualAudioDriverId): void {
    const task = this.running.get(id)
    if (!task) return
    logger.info(`取消下载 ${id}`)
    task.controller.abort()
  }

  /** 重新定位到已下载的安装包（用户关掉安装器后想再打开） */
  public reveal(id: VirtualAudioDriverId): void {
    const driver = findDriver(id)
    if (!driver) return
    const dest = this.destPath(driver)
    if (existsSync(dest)) shell.showItemInFolder(dest)
  }

  /** 安装包体积对得上就算完整；下载中断留下的残包会被这里挡掉并重新下 */
  private looksComplete(filePath: string, driver: VirtualAudioDriver): boolean {
    try {
      const size = statSync(filePath).size
      // 官网体积可能随版本变，留 10% 容差，避免明明完整却被判成残包
      return size > 0 && Math.abs(size - driver.bytes) <= Math.max(driver.bytes * 0.1, 4096)
    } catch {
      return false
    }
  }

  /**
   * 装驱动必须由用户在系统安装器里点（要管理员密码），这里只负责把它送到人面前。
   * macOS 的 .pkg 直接弹出安装向导；Windows 的 .zip 只能定位到文件所在目录。
   */
  private async launch(filePath: string): Promise<void> {
    if (filePath.endsWith('.zip')) {
      shell.showItemInFolder(filePath)
      return
    }
    const error = await shell.openPath(filePath)
    if (error) {
      logger.warn(`自动打开安装器失败：${error}`)
      shell.showItemInFolder(filePath)
    }
  }
}

export const virtualAudioDriverService = new VirtualAudioDriverService()
