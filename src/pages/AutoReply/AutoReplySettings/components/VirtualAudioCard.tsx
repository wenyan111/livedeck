import { Download, ExternalLink, FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { VirtualAudioDriverProgress, VirtualAudioDriverResult } from 'shared/electron-api'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import { driversForPlatform, type VirtualAudioDriver } from 'shared/virtualAudioDrivers'
import { Button } from '@/components/ui/button'
import type { TtsOutputDevice } from '@/utils/ttsPlayer'

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** 已经装好 VoiceMeeter 的话（枚举里能看到它的虚拟设备），就不用再推安装入口 */
const VOICEMEETER_RE = /voicemeeter/i

interface Props {
  devices: TtsOutputDevice[]
  onRescan: () => void
}

/**
 * 虚拟声卡面板。
 *
 * 为什么放在设置页里：话说了一半「要把播报送进直播间得先装虚拟声卡」，用户还得自己
 * 去官网找、还要认捐赠页——最麻烦的一步留给了最不熟的人。这里直接把安装包下下来、
 * 把安装器送到眼前。
 *
 * 只负责「下载 + 打开安装器」，静默安装不做：装声卡驱动要管理员密码，动系统音频栈
 * 这种事必须由用户自己在系统安装器里确认。
 */
export function VirtualAudioCard({ devices, onRescan }: Props) {
  const drivers = driversForPlatform(window.platform)
  const [progress, setProgress] = useState<VirtualAudioDriverProgress | null>(null)
  const [results, setResults] = useState<Record<string, VirtualAudioDriverResult>>({})
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)

  const installedVirtual = devices.filter(d => d.kind === 'virtual' || d.kind === 'multi')
  const hasVirtual = installedVirtual.length > 0
  const hasVoiceMeeter = devices.some(d => VOICEMEETER_RE.test(d.label))

  useEffect(() => {
    const offProgress = window.ipcRenderer.on(IPC_CHANNELS.tasks.tts.driverDownloadProgress, info =>
      setProgress(info),
    )
    const offDone = window.ipcRenderer.on(IPC_CHANNELS.tasks.tts.driverDownloadDone, result => {
      setProgress(null)
      setBusyId(null)
      setResults(prev => ({ ...prev, [result.id]: result }))
      if (!result.ok && result.error && result.error !== '已取消下载') setError(result.error)
    })
    return () => {
      offProgress()
      offDone()
    }
  }, [])

  const handleDownload = async (driver: VirtualAudioDriver) => {
    setError('')
    setBusyId(driver.id)
    try {
      const result = await window.ipcRenderer.invoke(
        IPC_CHANNELS.tasks.tts.downloadDriver,
        driver.id,
      )
      if (!result.ok && result.error && result.error !== '已取消下载') setError(result.error)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId(null)
      setProgress(null)
    }
  }

  const handleCancel = (driver: VirtualAudioDriver) => {
    void window.ipcRenderer.invoke(IPC_CHANNELS.tasks.tts.cancelDriverDownload, driver.id)
  }

  const downloading = progress ? drivers.find(d => d.id === progress.id) : null
  const mainDrivers = drivers.filter(d => d.required)
  const optionalDrivers = drivers.filter(d => !d.required && !hasVoiceMeeter)

  return (
    <div className="max-w-xl space-y-3 rounded-md border border-dashed p-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium">
          {hasVirtual ? '虚拟声卡已就绪' : '还差一块虚拟声卡'}
        </span>
        {hasVirtual ? (
          <span className="text-xs text-emerald-600">✓ {installedVirtual[0].label}</span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 px-2 text-xs text-muted-foreground"
            onClick={onRescan}
          >
            重新检测
          </Button>
        )}
      </div>

      {hasVirtual ? (
        <p className="text-xs text-muted-foreground">
          播报输出选它，直播平台 / OBS
          的麦克风也选同一块。刚装完还没重启的话，重启后才会出现在下拉里。
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          不装它，播报只能从扬声器响，进不了直播间。下面的包会下到「下载」文件夹。
        </p>
      )}

      {/* 正在下载：进度条 + 取消 */}
      {downloading && progress && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span>正在下载 {downloading.name}</span>
            <span className="text-muted-foreground">
              {formatSize(progress.transferred)}
              {progress.total > 0 && ` / ${formatSize(progress.total)}`}
              {progress.percent > 0 && ` · ${progress.percent}%`}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-150"
              style={{ width: `${Math.max(progress.percent, 2)}%` }}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">
              {progress.bytesPerSecond > 0 ? `${formatSize(progress.bytesPerSecond)}/s` : '连接中…'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-xs"
              onClick={() => handleCancel(downloading)}
            >
              取消
            </Button>
          </div>
        </div>
      )}

      {/* 没装：给下载入口。装好后这里只剩可选组件 */}
      {!hasVirtual &&
        mainDrivers.map(driver => {
          const result = results[driver.id]
          const busy = busyId === driver.id || progress?.id === driver.id
          return (
            <div key={driver.id} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" onClick={() => void handleDownload(driver)} disabled={busy}>
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  下载 {driver.name} · {formatSize(driver.bytes)}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  onClick={() =>
                    void window.ipcRenderer.invoke(IPC_CHANNELS.app.openExternal, driver.homepage)
                  }
                >
                  <ExternalLink className="mr-1 h-3 w-3" />
                  官网
                </Button>
                {result?.ok && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={() =>
                      void window.ipcRenderer.invoke(
                        IPC_CHANNELS.tasks.tts.revealDriverFile,
                        driver.id,
                      )
                    }
                  >
                    <FolderOpen className="mr-1 h-3 w-3" />
                    已在下载文件夹
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">{driver.summary}</p>
              <p className="text-xs text-muted-foreground">{driver.afterInstall}</p>
              <p className="text-xs text-muted-foreground">
                {driver.license} · 装完重启电脑，回来点上面的「重新检测」。
              </p>
              {result?.ok && (
                <p className="text-xs text-emerald-600">
                  ✓ 已下载完成{result.launched ? '，安装器已弹出' : ''}。
                </p>
              )}
            </div>
          )
        })}

      {/* 可选：主播也要说话才需要（Windows 用 VoiceMeeter 混音） */}
      {optionalDrivers.map(driver => (
        <div key={driver.id} className="space-y-1 border-t pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">可选：</span>
            <Button
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => void handleDownload(driver)}
              disabled={busyId === driver.id || progress?.id === driver.id}
            >
              下载 {driver.name} · {formatSize(driver.bytes)}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() =>
                void window.ipcRenderer.invoke(IPC_CHANNELS.app.openExternal, driver.homepage)
              }
            >
              <ExternalLink className="mr-1 h-3 w-3" />
              官网
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{driver.summary}</p>
        </div>
      ))}

      {error && (
        <p className="text-xs text-destructive">下载失败：{error}（可以先点「官网」手动下）</p>
      )}
    </div>
  )
}
