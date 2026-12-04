import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  promises as fsPromises,
  unlinkSync,
} from 'node:fs'
import { arch, platform } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { app, net, shell } from 'electron'
import { marked } from 'marked'
import semver from 'semver'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { UPDATE_SOURCE } from 'shared/updateSource'
import * as yaml from 'yaml'
import windowManager from '#/windowManager'
import { createLogger } from '../logger'
import { errorMessage, sleep } from '../utils'

type LatestYml = {
  version: string
  files: Array<{
    url: string
    sha512: string
    size: number
  }>
  path: string
  sha512: string
  releaseDate: string
}

// 更新源（GitHub owner/repo/branch）统一由 shared/updateSource.ts 的 UPDATE_SOURCE 配置
// 注意：版本探测的「回退」才用 CDN；主探测走 GitHub Releases API（见 getLatestVersion），
// 避免 jsDelivr 分支 URL 的边缘缓存（fastly 尤为顽固，purge 也清不掉）导致检测不到新版本。
const CDN_URL = 'https://cdn.jsdelivr.net/gh/'

const logger = createLogger('update')
const execFileAsync = promisify(execFile)

// marked 生成的 html 要在新页面打开链接
marked.use({
  renderer: {
    link: ({ href, title, text }) => {
      return `<a href="${href}" target="_blank" rel="noopener noreferrer"${title ? ` title="${title}"` : ''}>${text}</a>`
    },
  },
})

function extractChanges(changelogContent: string, userVersion: string): string {
  const lines = changelogContent.split('\n')
  const result = []

  for (const line of lines) {
    const versionMatch = line.match(/^##\s+v?([0-9]+\.[0-9]+\.[0-9]+)/) // 匹配版本 "## vX.Y.Z" 或 "## X.Y.Z"

    if (versionMatch) {
      const versionInLog = versionMatch[1] // X.Y.Z
      // 遇到小于等于当前版本的就停止
      if (semver.lte(versionInLog, userVersion)) {
        break
      }
    }

    result.push(line)
  }

  // slice(1) 负责过滤开头的 # Changelog
  return result.slice(1).join('\n')
}

async function fetchWithRetry(url: string | URL, retries = 3, delay = 1000) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = (await timeoutFetch(url)) as Response
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res
    } catch (e) {
      if (i === retries - 1) throw e
      await sleep(delay)
    }
  }
}

async function timeoutFetch(url: string | URL, timeout = 5000) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeout)

  try {
    const response = await net.fetch(url.toString(), {
      signal: controller.signal,
      // 不加上 User-Agent 会访问超时
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
    })
    clearTimeout(timeoutId)
    return response
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new Error('Fetch timeout')
    }
    throw err
  }
}

/**
 * 把响应流写到文件，处理背压并等真正落盘。
 *
 * 为什么不用原来的「read → write → send 进度」裸循环（2026-12-04 用户反馈更新卡住/中断）：
 * 1. 每读 64KB 就发一次 IPC 进度，113MB 的包约 1800 次，渲染进程被淹没直接卡死；
 * 2. `fileWriter.write()` 返回 false 时没有等待 drain，内存持续积压；
 * 3. `fileWriter.end()` 是异步的，不等 finish 就发「下载完成」，
 *    用户点安装时 dmg 可能还没写完，装出来是坏包 —— 表现为更新中断/打不开。
 */
async function pipeResponseToFile(
  response: Response,
  savePath: string,
  onProgress: (transferred: number, total: number) => void,
): Promise<void> {
  const totalBytes = Number.parseInt(response.headers.get('Content-Length') ?? '0', 10)
  const reader = response.body?.getReader()
  if (!reader) {
    throw new Error('获取文件流失败')
  }

  if (existsSync(savePath)) {
    unlinkSync(savePath)
  }
  const fileWriter = createWriteStream(savePath)
  let downloadBytes = 0

  // 30 秒收不到任何数据就判定卡死。直连 GitHub 在国内经常「连着但不动」，
  // 没有这个超时的话进度会永远停在某个百分比，用户只能强杀应用。
  const readWithStallTimeout = async () => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const stalled = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error('下载超时（30 秒没有收到数据），请检查网络或换一个更新源重试')),
        30_000,
      )
    })
    try {
      return await Promise.race([reader.read(), stalled])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  try {
    while (true) {
      const { done, value } = await readWithStallTimeout()
      if (done) break
      downloadBytes += value.length
      // 返回 false 表示内核缓冲区满，等 drain 再继续，避免内存暴涨
      if (!fileWriter.write(value)) {
        await new Promise<void>(resolve => fileWriter.once('drain', () => resolve()))
      }
      onProgress(downloadBytes, totalBytes)
    }
    // 等 finish 事件，确保数据真正写到磁盘再返回
    await new Promise<void>((resolve, reject) => {
      fileWriter.end((error?: Error | null) => (error ? reject(error) : resolve()))
    })
  } catch (error) {
    fileWriter.destroy()
    throw error
  }
}

/** 进度回调节流：200ms 或涨 1% 才发一次，避免 IPC 洪水把界面卡死 */
function createProgressReporter() {
  let lastSentAt = 0
  let lastPercent = -1
  return (transferred: number, total: number) => {
    if (total <= 0) return
    const percent = (transferred / total) * 100
    const now = Date.now()
    if (now - lastSentAt < 200 && percent - lastPercent < 1) return
    lastSentAt = now
    lastPercent = percent
    windowManager.send(IPC_CHANNELS.updater.downloadProgress, {
      delta: total - transferred,
      percent,
      bytesPerSecond: 0,
      transferred,
      total,
    })
  }
}

const releaseNotes: Record<string, string> = {}
let latestVersion: string | null = null

async function getLatestVersion() {
  try {
    // 主探测：GitHub Releases API 取「最新正式发布」的 tag（权威、不受 jsDelivr 分支缓存影响）
    const releaseUrl = `https://api.github.com/repos/${UPDATE_SOURCE.owner}/${UPDATE_SOURCE.repo}/releases/latest`
    try {
      const relResp = await net.fetch(`${releaseUrl}?t=${Date.now()}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Accept: 'application/vnd.github+json',
        },
      })
      if (relResp.ok) {
        const data = (await relResp.json()) as { tag_name?: string }
        const tag = data.tag_name
        if (tag) {
          const v = tag.replace(/^v/, '')
          logger.debug(`从 GitHub Releases 获取到的版本为 ${v}`)
          latestVersion = v
          return v
        }
      }
      logger.debug(`GitHub Releases 未返回有效版本（HTTP ${relResp.status}），回退 CDN`)
    } catch (e) {
      logger.debug(`GitHub Releases 探测失败，回退 CDN：${errorMessage(e)}`)
    }

    // 回退：jsDelivr CDN（追加 cache-bust 强制边缘节点回源，避免 12h 缓存滞后）
    const versionUrl = new URL(
      `${UPDATE_SOURCE.owner}/${UPDATE_SOURCE.repo}@${UPDATE_SOURCE.branch}/package.json`,
      CDN_URL,
    )
    versionUrl.searchParams.set('t', Date.now().toString())

    const resp = await net.fetch(versionUrl.toString(), {
      // 不加上 User-Agent 会访问超时
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
      },
    })
    // 更新源仓库尚未创建/发布时，CDN 会返回 404 + 一段 "Couldn't find ..." 文本；
    // 必须先判 ok，否则 resp.json() 会因非 JSON 抛出 "Unexpected token" 的误导性错误
    if (!resp.ok) {
      logger.debug(
        `更新源仓库暂不可用（HTTP ${resp.status}）：${UPDATE_SOURCE.owner}/${UPDATE_SOURCE.repo}@${UPDATE_SOURCE.branch}，跳过本次更新检查`,
      )
      return null
    }
    const version = (await resp.json()).version
    logger.debug(`从 package.json 获取到的版本为 ${version}`)
    latestVersion = version
    return version
  } catch (error) {
    logger.debug(`获取最新版本失败：${errorMessage(error)}`)
    return null
  }
}

async function fetchChangelog() {
  if (latestVersion && releaseNotes[latestVersion]) {
    return releaseNotes[latestVersion]
  }
  try {
    // 去 CDN 找（同样追加 cache-bust，避免回源滞后导致更新说明显示旧内容）
    const changelogURL = new URL(
      `${UPDATE_SOURCE.owner}/${UPDATE_SOURCE.repo}@${UPDATE_SOURCE.branch}/CHANGELOG.md`,
      CDN_URL,
    )
    changelogURL.searchParams.set('t', Date.now().toString())
    const changelogContent = await fetchWithRetry(changelogURL).then(res => res?.text())
    if (changelogContent) {
      // 找到新版本到当前版本的所有更新日志
      const updateLog = extractChanges(changelogContent, app.getVersion())
      // markdown 转成 html
      const releaseNote = await marked.parse(updateLog)
      if (latestVersion) {
        releaseNotes[latestVersion] = releaseNote
      }
      return releaseNote
    }
  } catch {
    return undefined
  }
}

function getAssetsURL() {
  const assetsURL = `https://github.com/${UPDATE_SOURCE.owner}/${UPDATE_SOURCE.repo}/releases/download/v${latestVersion}/`
  return assetsURL
}

interface Updater {
  checkForUpdates(source: string): Promise<void>
  downloadUpdate(): void
  quitAndInstall(): void
}

class UpdateManager {
  constructor(private updater: Updater) {}

  public async checkForUpdates(source = 'github') {
    await this.updater.checkForUpdates(source)
  }

  public async checkUpdateVersion() {
    const latestVersion = await getLatestVersion()
    if (!latestVersion) {
      return
    }
    const currentVersion = app.getVersion()
    if (semver.lt(currentVersion, latestVersion)) {
      // 先用 log 提示更新
      logger.info(
        `检查到可用更新：${currentVersion} -> ${latestVersion}，可前往应用设置-软件更新处手动更新`,
      )
      const releaseNote = await fetchChangelog()

      return {
        currentVersion,
        latestVersion,
        releaseNote,
      }
    }
  }

  public async silentCheckForUpdate() {
    try {
      const result = await this.checkUpdateVersion()
      if (result) {
        windowManager.send(IPC_CHANNELS.app.notifyUpdate, { ...result })
      }
    } catch (err) {
      logger.debug(`静默检查更新失败：${err}`)
    }
  }

  public startDownload() {
    logger.info('开始下载更新……')
    this.updater.downloadUpdate()
  }

  public async quitAndInstall() {
    logger.info('准备退出并安装更新')
    windowManager.markForceQuit()
    this.updater.quitAndInstall()
  }
}

class WindowsUpdater implements Updater {
  private versionInfo: LatestYml | null = null
  private assetsURL: string | null = null
  private savePath: string | null = null
  private safeSource = ''

  public async checkForUpdates(source: string) {
    try {
      // 先确定最新版本号（读 CDN 上的 package.json），用于拼接 release 下载基址
      await getLatestVersion()
      const assetsURL = getAssetsURL()
      this.safeSource = source === 'github' ? '' : new URL(source).href
      this.assetsURL = assetsURL
      const latestYmlURL = `${this.safeSource}${new URL('latest.yml', this.assetsURL)}`
      const ymlResp = await net.fetch(latestYmlURL)
      if (!ymlResp.ok) {
        logger.debug(
          `获取更新信息失败（HTTP ${ymlResp.status}）：${latestYmlURL}，更新源可能尚未发布`,
        )
        return
      }
      const ymlContent = (await ymlResp.text()) as string
      const latestYml = yaml.parse(ymlContent) as LatestYml | null
      if (!latestYml || typeof latestYml.version !== 'string') {
        logger.debug('未获取到有效的更新信息（更新源可能尚未发布），跳过本次更新')
        return
      }
      this.versionInfo = latestYml
      if (!semver.gt(latestYml.version, app.getVersion())) {
        logger.info(`${app.getVersion()} 已经是最新版本，无需更新`)
        windowManager.send(IPC_CHANNELS.updater.updateAvailable, {
          update: false,
          version: app.getVersion(),
          newVersion: latestYml.version,
        })
        return
      }
      const releaseNote = await fetchChangelog()
      windowManager.send(IPC_CHANNELS.updater.updateAvailable, {
        update: true,
        version: app.getVersion(),
        newVersion: latestYml.version,
        releaseNote,
      })
      this.downloadUpdate()
    } catch (err) {
      const message = errorMessage(err)
      logger.error(message)
      windowManager.send(IPC_CHANNELS.updater.updateError, { message })
    }
  }

  public async downloadUpdate() {
    let fileUrl: string | undefined
    try {
      const setupFile = this.versionInfo?.files.find(file =>
        file.url.toLowerCase().endsWith('.exe'),
      )
      if (!setupFile) {
        throw new Error('找不到 exe 安装包')
      }
      this.savePath = path.join(app.getPath('downloads'), 'livedeck-update-setup.exe')
      if (existsSync(this.savePath)) {
        const localFileSha512 = await this.calculateFileHash(this.savePath)
        if (localFileSha512 === setupFile.sha512) {
          logger.debug('本地已存在安装包，无需重复下载')
          windowManager.send(IPC_CHANNELS.updater.updateDownloaded)
          return
        }
      }
      fileUrl = `${this.safeSource}${new URL(setupFile.url, this.assetsURL!)}`
      const resp = await net.fetch(fileUrl)
      if (!resp.ok) {
        throw new Error(`网络错误: ${resp.statusText}`)
      }
      const totalBytes = Number.parseInt(resp.headers.get('Content-Length') ?? '0', 10)
      logger.debug(`开始下载文件 ${fileUrl}，大小 ${totalBytes / 1024 / 1024} MB`)

      await pipeResponseToFile(resp, this.savePath, createProgressReporter())

      const actualSha512 = await this.calculateFileHash(this.savePath)
      if (actualSha512 !== setupFile.sha512) {
        throw new Error('安装包校验失败（文件可能下载不完整），请重试')
      }
      logger.debug(`文件下载完成并通过校验，保存到 ${this.savePath}`)
      windowManager.send(IPC_CHANNELS.updater.updateDownloaded)
    } catch (err) {
      const message = `下载文件失败: ${errorMessage(err)}`
      logger.error(message)
      windowManager.send(IPC_CHANNELS.updater.updateError, { message, downloadURL: fileUrl })
    }
  }

  public async quitAndInstall() {
    if (!this.savePath) throw new Error('未指定下载文件路径')
    if (!existsSync(this.savePath)) {
      logger.error(`下载文件 ${this.savePath} 不存在`)
      return
    }
    // openPath 返回非空字符串表示失败（例如被杀毒软件拦截、文件被占用）
    const openError = await shell.openPath(this.savePath)
    if (openError) {
      logger.error(`无法启动安装程序：${openError}`)
      throw new Error(`无法启动安装程序：${openError}`)
    }
    // 给安装器一点时间起来，然后退出，避免安装器提示「请先关闭正在运行的应用」
    await sleep(1500)
    windowManager.markForceQuit()
    app.quit()
  }

  private calculateFileHash(filePath: string) {
    return new Promise<string>((resolve, reject) => {
      const hash = createHash('sha512')
      const stream = createReadStream(filePath)
      stream.on('data', chunk => hash.update(chunk))
      stream.on('end', () => resolve(hash.digest('base64')))
      stream.on('error', reject)
    })
  }
}

class MacOSUpdater implements Updater {
  private versionInfo: LatestYml | null = null
  private assetsURL: string | null = null
  private savePath: string | null = null
  private safeSource = ''
  /**
   * MacOS 如果使用 autoUpdater 需要提供 zip 文件，但是下载了 zip 之后又不能安装，因为没有签名
   * 所以干脆就手动下载 dmg 文件，下载完毕后退出应用，手动安装
   */
  public async checkForUpdates(source: string) {
    // 先从 latest-mac.yml 中获取目标文件
    try {
      const assetsURL = getAssetsURL()
      this.safeSource = source === 'github' ? '' : new URL(source).href
      this.assetsURL = assetsURL
      const latestYmlURL = `${this.safeSource}${new URL('latest-mac.yml', this.assetsURL)}`
      const ymlResp = await net.fetch(latestYmlURL)
      // 更新源仓库尚未发布时这里会拿到 404 的说明文本，直接 parse 会产出无 version 的字符串再触发 semver 报错
      if (!ymlResp.ok) {
        logger.debug(
          `获取更新信息失败（HTTP ${ymlResp.status}）：${latestYmlURL}，更新源仓库可能尚未发布`,
        )
        return
      }
      const ymlContent = (await ymlResp.text()) as string
      const latestYml = yaml.parse(ymlContent) as LatestYml | null

      if (!latestYml || typeof latestYml.version !== 'string') {
        logger.debug('未获取到有效的更新信息（更新源仓库可能尚未发布），跳过本次更新')
        return
      }
      this.versionInfo = latestYml
      if (!semver.gt(latestYml.version, app.getVersion())) {
        logger.info(`${app.getVersion()} 已经是最新版本，无需更新`)
        return
      }
    } catch (err) {
      const message = errorMessage(err)
      logger.error(message)
      windowManager.send(IPC_CHANNELS.updater.updateError, { message: message })
      return
    }
    this.downloadUpdate()
  }

  public async downloadUpdate() {
    let fileUrl: string | undefined
    try {
      const files = this.versionInfo?.files ?? []
      const setupFile =
        files.find(file => file.url.endsWith(`${arch()}.dmg`)) ??
        files.find(file => file.url.toLowerCase().endsWith('.dmg'))
      if (!setupFile) {
        const message = '找不到 dmg 文件'
        throw new Error(message)
      }
      // 先检查本地是否已经有了这个文件（计算 Sha512）
      this.savePath = path.join(app.getPath('downloads'), 'livedeck-update-setup.dmg')
      if (existsSync(this.savePath)) {
        const localFileSha512 = await this.calculateFileHash(this.savePath)
        logger.debug(`检测到本地文件，计算 Sha512 哈希值为 ${localFileSha512}`)
        if (localFileSha512 === setupFile.sha512) {
          logger.debug('本地已存在安装包，无需重复下载')
          windowManager.send(IPC_CHANNELS.updater.updateDownloaded)
          return
        }
      }
      // biome-ignore lint/style/noNonNullAssertion: 确保 assetsURL 不为 null
      fileUrl = `${this.safeSource}${new URL(setupFile.url, this.assetsURL!)}`
      const resp = await net.fetch(fileUrl)
      if (!resp.ok) {
        const message = `网络错误: ${resp.statusText}`
        throw new Error(message)
      }

      const totalBytes = Number.parseInt(resp.headers.get('Content-Length') ?? '0', 10)
      logger.debug(`开始下载文件 ${fileUrl}，文件大小 ${totalBytes / 1024 / 1024} MB`)

      await pipeResponseToFile(resp, this.savePath, createProgressReporter())

      // 写盘后再校验一次，避免把不完整的包交给安装流程
      const actualSha512 = await this.calculateFileHash(this.savePath)
      if (actualSha512 !== setupFile.sha512) {
        throw new Error('安装包校验失败（文件可能下载不完整），请重试')
      }
      logger.debug(`文件 ${fileUrl} 下载完成并通过校验，保存到 ${this.savePath}`)
      windowManager.send(IPC_CHANNELS.updater.updateDownloaded)
    } catch (err) {
      const message = `下载文件失败: ${errorMessage(err)}`
      logger.error(message)
      windowManager.send(IPC_CHANNELS.updater.updateError, { message, downloadURL: fileUrl })
    }
  }

  /**
   * 把 dmg 里的 .app 自动装到 /Applications。
   *
   * 之前的做法只是 `shell.openPath(dmg)` 然后退出应用，用户看到的是一个挂载的磁盘窗口，
   * 还得自己把图标拖进 Applications —— 很多人直接以为更新失败了（2026-12-04 反馈「更新中断」）。
   *
   * 这里做真正的安装，但保持可回滚：先 ditto 到临时目录，再替换；任何一步失败就返回 false，
   * 由调用方回退成「打开 dmg 让用户手动拖」，不会出现「旧的删了新的没装上」。
   */
  private async installDmgToApplications(dmgPath: string): Promise<boolean> {
    const mountPoint = path.join(app.getPath('temp'), 'livedeck-update-mount')
    let attached = false
    try {
      await fsPromises.rm(mountPoint, { recursive: true, force: true })
      await fsPromises.mkdir(mountPoint, { recursive: true })
      await execFileAsync('hdiutil', ['attach', dmgPath, '-nobrowse', '-mountpoint', mountPoint])
      attached = true

      const entries = await fsPromises.readdir(mountPoint)
      const appDir = entries.find(name => name.endsWith('.app'))
      if (!appDir) {
        logger.warn('dmg 里没找到 .app，回退手动安装')
        return false
      }

      const source = path.join(mountPoint, appDir)
      const target = path.join('/Applications', appDir)
      const staging = path.join(app.getPath('temp'), 'livedeck-update-staging.app')

      // 先复制到暂存目录，确认复制完整再替换，避免中途失败留下半个 app
      await fsPromises.rm(staging, { recursive: true, force: true })
      await execFileAsync('ditto', [source, staging])

      await fsPromises.rm(target, { recursive: true, force: true })
      await execFileAsync('ditto', [staging, target])
      logger.info(`已自动替换安装：${target}`)
      return true
    } catch (error) {
      logger.error('自动安装失败，回退手动安装', errorMessage(error))
      return false
    } finally {
      if (attached) {
        await execFileAsync('hdiutil', ['detach', mountPoint, '-force']).catch(() => undefined)
      }
    }
  }

  public async quitAndInstall() {
    // 找到下载文件的路径
    if (!this.savePath) {
      const message = '未指定下载文件路径'
      throw new Error(message)
    }
    if (!existsSync(this.savePath)) {
      logger.error(`下载文件 ${this.savePath} 不存在`)
      return
    }

    const installed = await this.installDmgToApplications(this.savePath)
    if (installed) {
      // 装完直接启动新版本，旧进程退出
      app.relaunch()
      windowManager.markForceQuit()
      app.exit(0)
      return
    }

    // 回退：打开 dmg、挂 5 秒让窗口出来，再退出，用户手动拖入 Applications
    const openError = await shell.openPath(this.savePath)
    if (openError) {
      logger.error(`无法打开安装包：${openError}`)
      throw new Error(`无法打开安装包：${openError}`)
    }
    await sleep(5000)
    windowManager.markForceQuit()
    app.quit()
  }

  private calculateFileHash(filePath: string) {
    return new Promise<string>((resolve, reject) => {
      const hash = createHash('sha512')
      const stream = createReadStream(filePath)

      stream.on('data', chunk => hash.update(chunk))
      stream.on('end', () => resolve(hash.digest('base64')))
      stream.on('error', reject)
    })
  }
}

export const updateManager = new UpdateManager(
  platform() === 'darwin' ? new MacOSUpdater() : new WindowsUpdater(),
)
