/**
 * 豆包声音复刻面板：选一段 10~30 秒的干净录音 → 训练 → 得到一个能当音色用的 speaker_id。
 *
 * 两条路都支持：
 * - 预付费：控制台买音色槽位，填 S_ 开头的 ID
 * - 后付费：开通声音复刻 2.0 + 音色服务，自己起一个 custom_ 开头的代号
 *
 * 复刻音色走 ICL 2.0（不是 3.0 预设音色），主进程会自动按 ID 前缀路由到老端点。
 */
import { Check, ExternalLink, Loader2, Mic2, RefreshCw, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { IPC_CHANNELS } from 'shared/ipcChannels'
import type { ClonedVoice, VoiceCloneMode } from 'shared/voiceClone'
import { validateCustomSpeakerId } from 'shared/voiceClone'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAutoReplyConfig } from '@/hooks/useAutoReplyConfig'

const CONSOLE_VOICE_URL =
  'https://console.volcengine.com/speech/new/setting/activate?projectName=default'

/** 状态 2/4 可用；1 训练中；3 失败 */
function statusText(status?: number): string {
  if (status === 2 || status === 4) return '训练完成，可以直接用'
  if (status === 1) return '还在训练中，稍后查状态'
  if (status === 3) return '训练失败，换一段录音再试'
  return ''
}

/** 浏览器读文件为纯 base64（不含 data: 前缀），IPC 传给主进程 */
function readAudioAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result
      if (typeof result !== 'string') return reject(new Error('读音频文件失败'))
      resolve(result.slice(result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error('读音频文件失败'))
    reader.readAsDataURL(file)
  })
}

export function VoiceClonePanel() {
  const { config, updateTTSConfig } = useAutoReplyConfig()
  const { tts } = config.comment
  const fileRef = useRef<HTMLInputElement>(null)

  const [audioName, setAudioName] = useState('')
  const [audioBase64, setAudioBase64] = useState('')
  const [audioFormat, setAudioFormat] = useState('')
  const [speakerId, setSpeakerId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const mode = tts.cloneMode ?? 'postpaid'
  const clones = tts.voiceClones ?? []

  const setMode = (next: VoiceCloneMode) => {
    updateTTSConfig({ cloneMode: next })
    setSpeakerId('')
    setMessage('')
  }

  const onPickFile = async (file?: File) => {
    if (!file) return
    setBusy(true)
    setMessage('')
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('音频最大 10MB，剪短一点再来')
      const base64 = await readAudioAsBase64(file)
      setAudioBase64(base64)
      setAudioName(file.name)
      setAudioFormat(file.name.split('.').pop()?.toLowerCase() ?? '')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  const validate = (): string | undefined => {
    if (!tts.volcApiKey) return '先填上面的语音 API Key'
    if (!audioBase64) return '先选一段录音'
    if (mode === 'prepaid') {
      if (!speakerId.trim()) return '填入控制台买的 S_ 开头音色 ID'
    } else {
      const error = validateCustomSpeakerId(speakerId.trim())
      if (error) return error
    }
    return undefined
  }

  const handleTrain = async () => {
    const error = validate()
    if (error) {
      setMessage(error)
      return
    }
    setBusy(true)
    setMessage('正在上传训练，10~30 秒的音频通常几十秒就好…')
    try {
      const result = await window.ipcRenderer.invoke(IPC_CHANNELS.tasks.tts.cloneVoice, {
        apiKey: tts.volcApiKey,
        audioBase64,
        audioFormat,
        mode,
        speakerId: speakerId.trim(),
      })
      if (!result.ok) {
        setMessage(result.error ?? '训练失败')
        return
      }
      const record: ClonedVoice = {
        id: result.speakerId ?? speakerId.trim(),
        label: speakerId.trim(),
        mode,
        createdAt: Date.now(),
        status: 'ready',
      }
      const next = [...clones.filter(c => c.id !== record.id), record]
      updateTTSConfig({ voiceClones: next, volcVoice: record.id })
      setMessage(
        `${statusText(result.status)}${result.availableTrainingTimes != null ? ` · 剩余训练 ${result.availableTrainingTimes} 次` : ''}`,
      )
    } finally {
      setBusy(false)
    }
  }

  const handleQuery = async (voice: ClonedVoice) => {
    setBusy(true)
    setMessage('')
    try {
      const result = await window.ipcRenderer.invoke(IPC_CHANNELS.tasks.tts.queryClonedVoice, {
        apiKey: tts.volcApiKey,
        speakerId: voice.id,
        mode: voice.mode,
      })
      setMessage(result.ok ? statusText(result.status) : (result.error ?? '查询失败'))
      if (result.ok) {
        updateTTSConfig({
          voiceClones: clones.map(c =>
            c.id === voice.id ? { ...c, status: 'ready' as const } : c,
          ),
        })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded-md border border-dashed p-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Mic2 className="h-4 w-4 text-muted-foreground" />
          <Label>声音复刻 · 用自己的声音播报</Label>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-6 px-2 text-xs text-muted-foreground"
          onClick={() =>
            void window.ipcRenderer.invoke(IPC_CHANNELS.app.openExternal, CONSOLE_VOICE_URL)
          }
        >
          <ExternalLink className="mr-1 h-3 w-3" />
          去开通声音复刻
        </Button>
      </div>

      <p className="text-xs text-muted-foreground">
        录 10~30
        秒干净人声（wav/mp3，≤10MB，只有一个人说话、没有背景音乐），训练出来的音色会出现在上方「音色」下拉里。
        复刻音色走声音复刻 2.0，不是 3.0 预设音色；合成会按字符计费。
      </p>

      <div className="flex flex-wrap gap-3">
        <div className="w-44 space-y-2">
          <Label>开通方式</Label>
          <Select value={mode} onValueChange={value => setMode(value as VoiceCloneMode)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="postpaid">后付费 · 自定义代号</SelectItem>
              <SelectItem value="prepaid">预付费 · S_ 槽位</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="w-52 space-y-2">
          <Label>{mode === 'prepaid' ? '音色 ID（S_ 开头）' : '音色代号（自定义）'}</Label>
          <Input
            value={speakerId}
            onChange={event => setSpeakerId(event.target.value)}
            placeholder={mode === 'prepaid' ? 'S_xxxxxxxx' : 'custom_my_voice'}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          accept=".wav,.mp3,.m4a,.ogg,.aac"
          className="hidden"
          onChange={event => void onPickFile(event.target.files?.[0])}
        />
        <Button
          variant="outline"
          size="sm"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          选录音{audioName ? ` · ${audioName}` : ''}
        </Button>
        <Button size="sm" onClick={() => void handleTrain()} disabled={busy}>
          {busy ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <Mic2 className="mr-1 h-3 w-3" />
          )}
          开始复刻
        </Button>
      </div>

      {message && <p className="text-xs text-muted-foreground">{message}</p>}

      {clones.length > 0 && (
        <div className="space-y-1.5">
          <Label className="text-xs">已复刻的音色</Label>
          {clones.map(voice => (
            <div key={voice.id} className="flex items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate" title={voice.id}>
                {voice.label}
                {tts.volcVoice === voice.id && (
                  <Check className="ml-1 inline h-3 w-3 text-green-600" />
                )}
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2"
                onClick={() => updateTTSConfig({ volcVoice: voice.id })}
              >
                用这个
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2"
                onClick={() => void handleQuery(voice)}
                disabled={busy}
              >
                <RefreshCw className="h-3 w-3" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-destructive"
                onClick={() => {
                  const next = clones.filter(c => c.id !== voice.id)
                  updateTTSConfig({ voiceClones: next })
                  if (tts.volcVoice === voice.id) {
                    updateTTSConfig({ volcVoice: 'multi_female_huoliyingxiao_nv_v3_uranus_bigtts' })
                  }
                }}
              >
                <Trash2 className="h-3 w-3" />
              </Button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
