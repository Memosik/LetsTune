import { useEffect, useState } from 'react'
import type { Provider, StoredSubscription, VpnProfile } from '../../../shared/types'
import { api } from '../api'
import type { Toast } from '../App'
import { IconBolt, IconCopy, IconEdit, IconPlus, IconQr, IconRefresh, IconTrash, IconUpload, IconClose } from './icons'

interface Props {
  profiles: VpnProfile[]
  selectedId: string | null
  notify: (title: string, desc?: string, kind?: Toast['kind']) => void
  onRefresh: () => Promise<void>
  onSelect: (id: string) => void
}

const emptyProfile = (): VpnProfile => ({
  id: '', name: '', provider: 'srtp', calls: [], peer: '127.0.0.1:9000',
  listen: '127.0.0.1:9000', n: 20, turnHost: '', turnPort: '', udp: true, wg: ''
})

export default function ProfilesView({ profiles, selectedId, notify, onRefresh, onSelect }: Props) {
  const [editing, setEditing] = useState<VpnProfile | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [subs, setSubs] = useState<StoredSubscription[]>([])
  const [ping, setPing] = useState<Record<string, number | null>>({})
  const [pingBusy, setPingBusy] = useState(false)
  const [subBusy, setSubBusy] = useState(false)

  const loadSubs = async () => {
    try { setSubs(await api.listSubscriptions()) } catch { /* older build */ }
  }
  useEffect(() => { loadSubs() }, [])

  const hostOf = (p: VpnProfile): string =>
    (p.peer ?? '').split(':')[0]?.trim() ?? ''

  const checkAvailabilityOf = async (list: VpnProfile[]) => {
    const hosts = [...new Set(list.map(hostOf).filter(Boolean))]
    if (!hosts.length) { notify('Нечего проверять', 'У профилей нет адреса сервера.', 'err'); return }
    setPingBusy(true)
    try {
      const res = await api.pingHosts(hosts)
      setPing(prev => ({ ...prev, ...res }))
    } catch (e) { notify('Проверка доступности не удалась', String(e), 'err') }
    finally { setPingBusy(false) }
  }

  const refreshSubs = async () => {
    setSubBusy(true)
    try {
      const out = await api.refreshSubscriptions()
      await loadSubs(); await onRefresh()
      notify('Мультиссылки обновлены',
        out.map(r => `${r.subscription.name}: +${r.added} ~${r.updated} -${r.removed}`).join(' · ') || 'Нет мультиссылок', 'ok')
    } catch (e) { notify('Не удалось обновить мультиссылки', String(e), 'err') }
    finally { setSubBusy(false) }
  }

  const deleteSub = async (s: StoredSubscription) => {
    if (!confirm(`Удалить мультиссылку «${s.name}»? Её профили будут удалены.`)) return
    try {
      await api.deleteSubscription(s.id)
      await loadSubs(); await onRefresh()
      notify('Мультиссылка удалена', s.name, 'ok')
    } catch (e) { notify('Не удалось удалить мультиссылку', String(e), 'err') }
  }

  const save = async () => {
    if (!editing) return
    if (!editing.name.trim()) { notify('Укажите имя профиля', undefined, 'err'); return }
    if (editing.provider === 'srtp' && !editing.peer?.trim()) {
      notify('Укажите адрес пира', 'Для SRTP это IP:порт вашего сервера, например 203.0.113.10:57000.', 'err')
      return
    }
    try {
      await api.saveProfile({ ...editing, dion: editing.provider === 'srtp' ? !!editing.dion : false })
      setEditing(null)
      await onRefresh()
      notify('Профиль сохранён', editing.name, 'ok')
    } catch (e) { notify('Не удалось сохранить', String(e), 'err') }
  }

  const remove = async (p: VpnProfile) => {
    if (!confirm(`Удалить профиль «${p.name}»?`)) return
    try { await api.deleteProfile(p.id); await onRefresh(); notify('Профиль удалён', p.name, 'ok') }
    catch (e) { notify('Не удалось удалить', String(e), 'err') }
  }

  const doImport = async () => {
    const text = importText.trim()
    try {
      if (/^https?:\/\//i.test(text)) {
        const r = await api.importSubscription(text)
        setImportOpen(false); setImportText('')
        await loadSubs(); await onRefresh()
        notify('Мультиссылка добавлена', `${r.subscription.name}: +${r.added} новых, ~${r.updated} обновлено`, 'ok')
        return
      }
      const p = await api.importLink(text)
      setImportOpen(false); setImportText(''); await onRefresh()
      notify('Профиль импортирован', p.name, 'ok')
    } catch (e) { notify('Не удалось импортировать', String(e), 'err') }
  }

  const copyLink = async (p: VpnProfile) => {
    try {
      const link = await api.exportLink(p.id)
      await navigator.clipboard.writeText(link)
      notify('Ссылка скопирована', link.slice(0, 46) + '…', 'ok')
    } catch (e) { notify('Не удалось экспортировать', String(e), 'err') }
  }

  const field = (key: keyof VpnProfile, label: string, mono = false, placeholder = '') => (
    <div className="field" key={key}>
      <label>{label}</label>
      <input className={'input' + (mono ? ' mono' : '')} placeholder={placeholder}
        value={String(editing?.[key] ?? '')} onChange={e => setEditing(prev => prev ? { ...prev, [key]: e.target.value } : prev)} />
    </div>
  )

  return (
    <>
      <div className="section-head">
        <div>
          <h1 className="view-title">Профили</h1>
          <div className="view-desc">Несколько конфигураций — переключайтесь без переподключения настроек</div>
        </div>
        <div className="flex">
          {subs.length > 0 && (
            <button className="btn" disabled={subBusy} onClick={refreshSubs}><IconRefresh size={15} />Обновить мультиссылки</button>
          )}
          <button className="btn" disabled={pingBusy || profiles.length === 0} onClick={() => checkAvailabilityOf(profiles)} title="Проверить доступность всех серверов (ICMP)">
            <IconBolt size={16} />Доступность{pingBusy ? '…' : ''}
          </button>
          <button className="btn" onClick={() => setImportOpen(true)}><IconUpload size={16} />Импорт</button>
          <button className="btn btn-primary" onClick={() => setEditing(emptyProfile())}><IconPlus size={16} />Новый профиль</button>
        </div>
      </div>

      {profiles.length === 0 ? (
        <div className="card empty">
          <IconQr size={38} />
          <div className="empty-title">Пока нет профилей</div>
          <div className="empty-desc">Вставьте ссылку vbridge://, csqtt:// или wdtt:// — либо создайте профиль вручную.</div>
          <div className="flex" style={{ justifyContent: 'center', marginTop: 18 }}>
            <button className="btn btn-primary" onClick={() => setImportOpen(true)}>Импортировать ссылку</button>
            <button className="btn" onClick={() => setEditing(emptyProfile())}>Создать вручную</button>
          </div>
        </div>
      ) : (
        <div className="list">
          {profiles.map(p => (
            <div key={p.id} className={'list-item' + (selectedId === p.id ? ' selected' : '')}>
              <div className="item-icon"><IconQr size={17} /></div>
              <div className="item-main" onClick={() => onSelect(p.id)} style={{ cursor: 'pointer' }}>
                <div className="item-name">{p.name}</div>
                <div className="item-meta">{p.peer ?? p.calls?.[0] ?? '—'} · {p.n ?? 20} соединений</div>
              </div>
              <span className={'badge ' + p.provider}>{p.provider}</span>
              {p.subId && <span className="badge wg" title="Профиль из мультиссылки">мультиссылка</span>}
              {(() => {
                const h = hostOf(p)
                if (!h || !(h in ping)) return null
                const ok = ping[h] != null
                return (
                  <span className="badge" style={{ color: ok ? 'var(--green)' : 'var(--red, #f87171)' }}
                    title={`Доступность сервера ${h} (ICMP)`}>
                    ⚡ {ok ? 'доступен' : 'недоступен'}
                  </span>
                )
              })()}
              {selectedId === p.id && <span className="badge" style={{ color: 'var(--green)' }}>выбран</span>}
              <div className="item-actions">
                <button className="icon-btn" title="Проверить доступность сервера (ICMP)" disabled={pingBusy || !hostOf(p)} onClick={() => checkAvailabilityOf([p])}><IconBolt size={16} /></button>
                <button className="icon-btn" title="Копировать ссылку" onClick={() => copyLink(p)}><IconCopy /></button>
                <button className="icon-btn" title="Изменить" onClick={() => setEditing({ ...p, provider: p.provider === 'csqtt' ? 'csqtt' : 'srtp' })}><IconEdit /></button>
                <button className="icon-btn danger" title="Удалить" onClick={() => remove(p)}><IconTrash /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {subs.length > 0 && (
        <div className="card card-pad" style={{ marginTop: 20 }}>
          <div className="card-title">Мультиссылки</div>
          <p className="card-sub">Серверы обновляются автоматически при запуске приложения и по кнопке «Обновить мультиссылки».</p>
          <div className="list">
            {subs.map(s => (
              <div className="list-item" key={s.id}>
                <div className="item-icon"><IconBolt size={17} /></div>
                <div className="item-main">
                  <div className="item-name">{s.name}</div>
                  <div className="item-meta mono" style={{ wordBreak: 'break-all' }}>{s.url}</div>
                  <div className="item-meta">
                    {s.entryIds.length} серверов{s.lastSyncAt ? ` · обновлено ${new Date(s.lastSyncAt).toLocaleString('ru-RU')}` : ''}
                  </div>
                </div>
                <button className="btn btn-sm" disabled={subBusy} onClick={refreshSubs}><IconRefresh size={14} />Обновить</button>
                <button className="icon-btn danger" title="Удалить мультиссылку и её профили" onClick={() => deleteSub(s)}><IconTrash size={15} /></button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="card card-pad" style={{ marginTop: 20 }}>
        <div className="card-title">Форматы импорта</div>
        <p className="card-sub">Поддерживаются форматы vbridge, csqtt, srtp и мультиссылки</p>
        <div className="grid-2">
          <div className="hint">
            <b className="text-sm">http://…/sub/&lt;token&gt;</b> — мультиссылка (API-подписка): несколько серверов по одной ссылке.<br />
            <b className="text-sm">vbridge://</b> — base64 JSON с параметрами TURN/WireGuard.<br />
            <b className="text-sm">csqtt://</b> — зашифрованная ссылка CSQTT 2.5.
          </div>
          <div className="hint">
            <b className="text-sm">srtp</b> — WireGuard-конфиг клиента SRTP (вставьте текст `[Interface]…`).<br />
            <b className="text-sm">.txt / .vbridge</b> — экспортированные ссылки.
          </div>
        </div>
      </div>

      {editing && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setEditing(null) }}>
          <div className="modal">
            <div className="modal-head">
              <div className="modal-title">{editing.id ? 'Изменить профиль' : 'Новый профиль'}</div>
              <button className="icon-btn" onClick={() => setEditing(null)}><IconClose /></button>
            </div>
            {field('name', 'Название', false, 'Мой сервер')}
            <div className="field">
              <label>Протокол</label>
              <select className="select" value={editing.provider}
                onChange={e => setEditing({ ...editing, provider: e.target.value as Provider })}>
                <option value="csqtt">CSQTT 2.5 (вход DION)</option>
                <option value="srtp">SRTP (вход DION)</option>
              </select>
            </div>
            {field('peer', 'Адрес пира (IP:PORT)', true, '127.0.0.1:9000')}
            <div className="hint" style={{ marginTop: -8, marginBottom: 12 }}>
              Для SRTP укажите IP:порт вашего сервера, например <span className="mono">203.0.113.10:57000</span>.
            </div>
            <div className="row">
              {field('listen', 'Локальный слушатель', true, '127.0.0.1:9000')}
              <div className="field">
                <label>Соединения</label>
                <input className="input" type="number" min="1" max="64" value={editing.n ?? 20}
                  onChange={e => setEditing({ ...editing, n: Number(e.target.value) })} />
              </div>
            </div>
            <div className="field">
              <label>WireGuard / Amnezia конфигурация</label>
              <textarea className="textarea" style={{ minHeight: 140 }} value={editing.wg ?? ''}
                placeholder={'[Interface]\nPrivateKey = ...\nAddress = 10.100.0.2/32\n...'}
                onChange={e => setEditing({ ...editing, wg: e.target.value })} />
            </div>
            <div className="hint" style={{ marginTop: 2 }}>
              {editing.provider === 'srtp' ? 'SRTP использует сессию DION.' : 'CSQTT использует сессию DION.'}
              {' '}Вход — на вкладке «Авторизация».
            </div>
            {editing.provider === 'csqtt' && field('token', 'CSQTT токен доступа', true)}
            <div className="modal-foot">
              <button className="btn" onClick={() => setEditing(null)}>Отмена</button>
              <button className="btn btn-primary" onClick={save}>Сохранить</button>
            </div>
          </div>
        </div>
      )}

      {importOpen && (
        <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setImportOpen(false) }}>
          <div className="modal">
            <div className="modal-head">
              <div className="modal-title">Импорт профиля</div>
              <button className="icon-btn" onClick={() => setImportOpen(false)}><IconClose /></button>
            </div>
            <p className="card-sub">Вставьте мультиссылку (http://…/*.json — список серверов придёт сам), либо ссылку vbridge://, csqtt://, wdtt:// или vkturnproxy://</p>
            <div className="field">
              <label>Ссылка</label>
              <textarea className="textarea" value={importText} onChange={e => setImportText(e.target.value)}
                placeholder={'http://203.0.113.10:18080/sub/токен\nили vbridge://eyJ0dXJuIjoiLi4uIn0='} />
            </div>
            <div className="flex" style={{ marginTop: 4 }}>
              <button className="btn btn-sm" onClick={async () => {
                try {
                  const text = await navigator.clipboard.readText()
                  if (text) setImportText(text.trim())
                } catch { notify('Нет доступа к буферу', undefined, 'err') }
              }}>Из буфера обмена</button>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setImportOpen(false)}>Отмена</button>
              <button className="btn btn-primary" onClick={doImport} disabled={!importText.trim()}>Импортировать</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
