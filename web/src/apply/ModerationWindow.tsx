import { useRef, useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useGenres, type Genre } from '../api'
import CollapseButton from '../panel/CollapseButton'
import Window from '../panel/Window'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { LINK_KINDS } from './applyStore'
import { apiUrl } from '../backend'

// Read once, when the page loads: the map rewrites the address on every change
// of genre, year or city, and the parameter does not survive that.
const MODERATING = new URLSearchParams(window.location.search).has('moderate')

type Application = {
  id: number
  name: string
  kind: string
  city_name: string
  genres: string[]
  year: number | null
  description: string
  contact: string
  links: { kind: string; url: string }[]
  open_to_support: boolean
  created_at: string
}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * The list as the window needs it. Everything in an application was typed by
 * a stranger, and the answer itself may be from another server build, so a
 * field of the wrong type becomes empty rather than breaking the window.
 */
function parseApplications(data: unknown): Application[] {
  if (!Array.isArray(data)) return []
  const out: Application[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const a = item as Record<string, unknown>
    if (typeof a.id !== 'number') continue
    out.push({
      id: a.id,
      name: text(a.name),
      kind: text(a.kind),
      city_name: text(a.city_name),
      genres: Array.isArray(a.genres) ? a.genres.filter((g): g is string => typeof g === 'string') : [],
      year: typeof a.year === 'number' ? a.year : null,
      description: text(a.description),
      contact: text(a.contact),
      links: Array.isArray(a.links)
        ? a.links.flatMap((l: unknown) => {
            if (!l || typeof l !== 'object') return []
            const link = l as Record<string, unknown>
            return typeof link.url === 'string' && link.url ? [{ kind: text(link.kind), url: link.url }] : []
          })
        : [],
      open_to_support: a.open_to_support === true,
      created_at: text(a.created_at),
    })
  }
  return out
}

const NO_CONNECTION = 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.'
const BAD_TOKEN = 'Токен не подошёл.'

function initialFrame() {
  const w = window.innerWidth
  const h = window.innerHeight
  const width = Math.min(460, Math.max(320, w - 340 - 24))
  const height = Math.min(560, h - 72)
  // A little lower than the application form, so the two do not lie exactly on each other.
  return { x: Math.max(12, Math.round(340 + (w - 340 - width) / 2)), y: 60, width, height }
}

/** The owner's window for new applications. Not linked from anywhere: it opens by the address alone. */
export default function ModerationWindow() {
  const [closed, setClosed] = useState(false)
  if (!MODERATING || closed) return null
  return <Moderation onClose={() => setClosed(true)} />
}

function Moderation({ onClose }: { onClose: () => void }) {
  const country = useMapStore((s) => s.country)
  const { data: genres = [] } = useGenres(country)
  const queryClient = useQueryClient()

  // The token stays in this component's memory and nowhere else. The list is
  // fetched by hand and not through the query cache for the same reason: a
  // query key would carry the token into the cache.
  const [draft, setDraft] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [applications, setApplications] = useState<Application[]>([])
  const [loading, setLoading] = useState(false)
  /** What went wrong with the token or the list. */
  const [notice, setNotice] = useState('')
  const tokenInput = useRef<HTMLInputElement>(null)

  /** Back to the token field: the server no longer takes the token. */
  const signOut = () => {
    setToken(null)
    setApplications([])
    setDraft('')
    setNotice(BAD_TOKEN)
  }

  const load = async (withToken: string) => {
    setLoading(true)
    setNotice('')
    try {
      const res = await fetch(apiUrl('/api/admin/applications'), { headers: { Authorization: `Bearer ${withToken}` } })
      if (res.status === 401) {
        signOut()
        return
      }
      if (res.status === 404) {
        setToken(null)
        setNotice('Модерация выключена: на сервере не задан ADMIN_TOKEN.')
        return
      }
      if (!res.ok) {
        setNotice(`Сервер ответил ошибкой ${res.status}. Попробуйте ещё раз чуть позже.`)
        return
      }
      setApplications(parseApplications(await res.json()))
      setToken(withToken)
    } catch {
      setNotice(NO_CONNECTION)
    } finally {
      setLoading(false)
    }
  }

  const onSignIn = (e: FormEvent) => {
    e.preventDefault()
    const value = draft.trim()
    if (!value) {
      setNotice('Введите токен модератора.')
      tokenInput.current?.focus()
      return
    }
    void load(value)
  }

  /** Publishes or rejects one application. Returns a sentence for the card when it did not work. */
  const decide = async (id: number, action: 'approve' | 'reject'): Promise<string> => {
    if (token === null) return ''
    let res: Response
    try {
      res = await fetch(apiUrl(`/api/admin/applications/${id}/${action}`), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      })
    } catch {
      return NO_CONNECTION
    }
    if (res.status === 401) {
      signOut()
      return ''
    }
    // 404: the application is already gone (decided in another tab), which is as good as done.
    if (!res.ok && res.status !== 404) return `Сервер ответил ошибкой ${res.status}. Попробуйте ещё раз.`
    setApplications((list) => list.filter((a) => a.id !== id))
    // The map, the lists and the counts all change with a new artist, so every cached answer is refetched.
    if (action === 'approve') void queryClient.invalidateQueries()
    return ''
  }

  return (
    <Window id="moderate" initial={initialFrame} minWidth={320} minHeight={280} mobileClassName="h-[70dvh] w-full shrink-0">
      <aside
        aria-label="Модерация заявок"
        className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl"
      >
        <header className="window-drag flex items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-4 sm:cursor-move">
          <h2 className="text-sm leading-tight font-semibold text-ink">Модерация заявок</h2>
          <div className="flex shrink-0 items-center">
            <CollapseButton id="moderate" />
            <button
              onClick={onClose}
              aria-label="Закрыть модерацию"
              className="rounded-lg p-2 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>

        {token === null ? (
          <form onSubmit={onSignIn} className="flex flex-col gap-2 p-4">
            <label htmlFor="moderate-token" className="text-sm font-medium text-ink">
              Токен модератора
            </label>
            <div className="flex gap-2">
              <input
                ref={tokenInput}
                id="moderate-token"
                type="password"
                autoComplete="off"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                aria-invalid={!!notice}
                aria-describedby={notice ? 'moderate-notice' : undefined}
                className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-raised px-3 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent"
              />
              <button
                type="submit"
                disabled={loading}
                className="h-9 shrink-0 rounded-lg border border-accent bg-accent-soft px-3 text-sm font-medium text-accent-ink hover:bg-accent-soft-2 disabled:cursor-default disabled:opacity-60"
              >
                {loading ? 'Проверяем…' : 'Войти'}
              </button>
            </div>
            {notice && (
              <p id="moderate-notice" role="alert" className="text-sm text-danger">
                {notice}
              </p>
            )}
          </form>
        ) : (
          <div className="scroll-thin flex flex-1 flex-col gap-3 overflow-y-auto p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm text-ink-2" role="status">
                {applications.length === 0
                  ? 'Новых заявок нет.'
                  : `${applications.length} ${plural(applications.length, 'новая заявка', 'новые заявки', 'новых заявок')}`}
              </p>
              <button
                onClick={() => void load(token)}
                disabled={loading}
                className="h-9 shrink-0 rounded-lg border border-line bg-raised px-3 text-sm text-ink-2 hover:border-line-strong hover:text-ink disabled:cursor-default disabled:opacity-60"
              >
                {loading ? 'Обновляем…' : 'Обновить'}
              </button>
            </div>
            {notice && (
              <p role="alert" className="text-sm text-danger">
                {notice}
              </p>
            )}
            {applications.map((a) => (
              <Card key={a.id} application={a} genres={genres} decide={decide} />
            ))}
          </div>
        )}
      </aside>
    </Window>
  )
}

const linkLabel = (kind: string) => LINK_KINDS.find((l) => l.kind === kind)?.label ?? kind

function sentAt(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Card({
  application: a,
  genres,
  decide,
}: {
  application: Application
  genres: Genre[]
  decide: (id: number, action: 'approve' | 'reject') => Promise<string>
}) {
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')

  const run = async (action: 'approve' | 'reject') => {
    setBusy(true)
    setError('')
    const failed = await decide(a.id, action)
    // On success the card is already gone; these only matter when it stays.
    setBusy(false)
    setConfirming(false)
    setError(failed)
  }

  const kind = a.kind === 'group' ? 'Группа' : a.kind === 'person' ? 'Сольный исполнитель' : a.kind
  const facts = [kind, a.city_name, a.year ? (a.kind === 'group' ? `основана в ${a.year}` : `на сцене с ${a.year}`) : '']
    .filter(Boolean)
    .join(' · ')
  const secondary =
    'h-9 rounded-lg border border-line bg-raised px-3 text-sm text-ink-2 hover:border-line-strong hover:text-ink disabled:cursor-default disabled:opacity-60'

  return (
    <article className="flex flex-col gap-2 rounded-xl border border-line bg-raised p-3 [overflow-wrap:anywhere]">
      <div>
        <h3 className="font-medium text-ink">{a.name}</h3>
        <p className="text-xs text-ink-3">{facts}</p>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        {a.genres.map((slug) => (
          <span key={slug} className="rounded-full bg-raised-2 px-2 py-0.5 text-[11px] text-ink-2">
            {genres.find((g) => g.slug === slug)?.name ?? slug}
          </span>
        ))}
        {a.open_to_support && (
          <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] text-accent-ink">готовы на разогрев</span>
        )}
      </div>

      {a.description && <p className="text-sm whitespace-pre-wrap text-ink-2">{a.description}</p>}

      <dl className="flex flex-col gap-1 text-sm">
        <div>
          <dt className="inline text-ink-3">Контакт: </dt>
          <dd className="inline text-ink">{a.contact}</dd>
        </div>
        {a.links.map((link, i) => (
          <div key={i}>
            <dt className="inline text-ink-3">{linkLabel(link.kind)}: </dt>
            <dd className="inline">
              {/* Only a web address becomes a link: anything else (javascript:, data:) stays text. */}
              {/^https?:\/\//i.test(link.url) ? (
                <a href={link.url} target="_blank" rel="noopener noreferrer" className="text-accent-ink underline">
                  {link.url}
                </a>
              ) : (
                <span className="text-ink">{link.url}</span>
              )}
            </dd>
          </div>
        ))}
      </dl>

      <p className="text-xs text-ink-3">Отправлена {sentAt(a.created_at)}</p>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}

      {confirming ? (
        <div role="group" aria-label="Подтверждение отклонения" className="flex flex-wrap items-center gap-2">
          <p className="basis-full text-sm text-ink">Отклонить и удалить заявку?</p>
          <button
            onClick={() => void run('reject')}
            disabled={busy}
            className="h-9 rounded-lg border border-line-strong bg-raised px-3 text-sm font-medium text-danger hover:bg-raised-2 disabled:cursor-default disabled:opacity-60"
          >
            {busy ? 'Удаляем…' : 'Да, удалить'}
          </button>
          {/* The focus lands on the harmless answer. */}
          <button autoFocus onClick={() => setConfirming(false)} disabled={busy} className={secondary}>
            Отмена
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => void run('approve')}
            disabled={busy}
            className="h-9 rounded-lg border border-accent bg-accent-soft px-3 text-sm font-medium text-accent-ink hover:bg-accent-soft-2 disabled:cursor-default disabled:opacity-60"
          >
            {busy ? 'Публикуем…' : 'Опубликовать'}
          </button>
          <button onClick={() => setConfirming(true)} disabled={busy} className={secondary}>
            Отклонить
          </button>
        </div>
      )}
    </article>
  )
}
