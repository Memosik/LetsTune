import { useEffect, useState } from 'react'
import type { LogEntry } from '../../../shared/types'
import { api } from '../api'
import { IconDownload, IconTrash } from './icons'

export default function LogView({ logs, onClear }: { logs: LogEntry[]; onClear: () => Promise<void> }) {
  const [verbose, setVerbose] = useState(false)
  useEffect(() => { api.getSettings().then(s => setVerbose(!!s.verboseLogs)).catch(() => {}) }, [])

  const toggleVerbose = async () => {
    const s = await api.getSettings()
    await api.saveSettings({ ...s, verboseLogs: !verbose })
    setVerbose(v => !v)
  }

  // Critical errors by default; verbose shows everything the engine emits.
  const shown = verbose ? logs : logs.filter(l => l.level === 'err')

  const exportLog = () => {
    const text = logs.map(l => `${new Date(l.time).toISOString()} [${l.tag}] ${l.message}`).join('\n')
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
    a.download = `letstune-${new Date().toISOString().slice(0, 10)}.log`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <div className="section-head">
        <div><h1 className="view-title">Журнал</h1>
          <div className="view-desc">{verbose ? 'Verbose: все сообщения движка' : 'Только критические ошибки'}</div></div>
        <div className="flex">
          <button className={'btn btn-sm' + (verbose ? ' btn-primary' : '')} onClick={toggleVerbose}
            title="Показывать все сообщения движка (для отладки)">
            Verbose
          </button>
          <button className="btn btn-sm" onClick={exportLog}><IconDownload size={15} />Экспорт</button>
          <button className="btn btn-sm btn-danger" onClick={onClear}><IconTrash size={15} />Очистить</button>
        </div>
      </div>
      <div className="log-list">
        {shown.length === 0 && <div className="hint">{verbose ? 'Сообщений нет.' : 'Критических ошибок нет.'}</div>}
        {shown.map((l, i) => (
          <div className="log-line" key={i}>
            <span className="log-time">{new Date(l.time).toLocaleTimeString('ru-RU')}</span>
            <span className={'log-tag ' + l.level}>{l.tag}</span>
            <span className="log-msg">{l.message}</span>
          </div>
        ))}
      </div>
    </>
  )
}
