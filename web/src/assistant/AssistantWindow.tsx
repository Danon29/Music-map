import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useGenres, useYears } from '../api'
import CollapseButton from '../panel/CollapseButton'
import Window from '../panel/Window'
import { plural } from '../plural'
import { useMapStore } from '../store'
import { useTourStore } from '../tour/tourStore'
import type { AppliedAction } from './actions'
import { MAX_INPUT, useAssistantStore, type ChatMessage } from './assistantStore'
import Capabilities from './Capabilities'
import RichText from './RichText'
import VoiceButton from './VoiceButton'

const SUGGESTIONS = [
  'Собери рок-тур на 6 городов',
  'Расставь даты на мой маршрут с 12 марта 2027 года',
  'Кого позвать на разогрев в Казани?',
]

/** How close to the bottom still counts as "at the bottom", in pixels. */
const STICK_PX = 48

/** Whether the right-hand window (a city, a cluster list or the route) is open. */
const rightWindowOpen = () => {
  const map = useMapStore.getState()
  return useTourStore.getState().active || map.cityId !== null || map.cluster !== null
}

/**
 * Bottom left, next to the sidebar. The time machine is centred in the part
 * of the map the windows leave free; where the screen is too narrow for both
 * side by side, the window opens above the bar instead of on top of it.
 */
function initialFrame() {
  const w = window.innerWidth
  const h = window.innerHeight
  const width = Math.min(380, Math.max(300, w - 344 - 12))
  const height = Math.min(460, h - 24)
  const x = Math.max(12, Math.min(344, w - width - 12))
  // The bar's widest form: 448px around the middle of the free area (see TimeMachine).
  const barLeft = (340 + w - (rightWindowOpen() ? 400 : 0)) / 2 - 224
  const lift = x + width + 8 > barLeft ? 128 : 0
  return { x, y: Math.max(12, h - height - 12 - lift), width, height }
}

export default function AssistantWindow() {
  const open = useAssistantStore((s) => s.open)
  if (!open) return null
  return <Chat />
}

function Chat() {
  const status = useAssistantStore((s) => s.status)
  const model = useAssistantStore((s) => s.model)
  const messages = useAssistantStore((s) => s.messages)
  const draft = useAssistantStore((s) => s.draft)
  const busy = useAssistantStore((s) => s.busy)
  const setOpen = useAssistantStore((s) => s.setOpen)
  const setDraft = useAssistantStore((s) => s.setDraft)
  const checkStatus = useAssistantStore((s) => s.checkStatus)
  const send = useAssistantStore((s) => s.send)
  const stop = useAssistantStore((s) => s.stop)
  const clear = useAssistantStore((s) => s.clear)

  const country = useMapStore((s) => s.country)
  const year = useMapStore((s) => s.year)
  const rightWindow = useMapStore((s) => s.cityId !== null || s.cluster !== null)
  const tour = useTourStore((s) => s.active)
  const { data: genres = [] } = useGenres(country)
  const { data: years } = useYears(country)
  const genreName = (slug: string) => genres.find((g) => g.slug === slug)?.name ?? slug

  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  // True while the list follows new content; false once the user has scrolled up to read.
  const stick = useRef(true)

  useEffect(() => {
    const el = list.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [messages, status])

  // A disabled field loses the focus, so it is given back when the answer has ended.
  useEffect(() => {
    if (!busy && status === 'ready') input.current?.focus({ preventScroll: true })
  }, [busy, status])

  const ready = status === 'ready'
  // What went wrong with the microphone, shown above the input until the next try.
  const [voiceError, setVoiceError] = useState('')
  const canSend = ready && !busy && draft.trim() !== ''

  const submit = (text: string) => {
    if (!ready || busy || !text.trim()) return
    // The user's own message is always brought into view.
    stick.current = true
    if (text === draft) setDraft('')
    void send(text)
  }
  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    submit(draft)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter while a word is being composed (an input method) confirms the word, not the message.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    submit(draft)
  }

  // On a phone the time machine sits at the bottom of the screen, unless a
  // bottom sheet has hidden it; the chat is lifted to leave the bar in view.
  const barShown = !!years && !tour && !rightWindow
  const mobile = `w-full shrink-0 ${
    barShown ? (year === null ? 'mb-[4.5rem] h-[46dvh]' : 'mb-40 h-[40dvh]') : 'h-[46dvh]'
  }`

  return (
    <Window id="assistant" initial={initialFrame} minWidth={300} minHeight={280} mobileClassName={mobile}>
      <aside
        aria-label="Ассистент"
        className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl"
      >
        <header className="window-drag flex items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-4 sm:cursor-move">
          <div className="min-w-0">
            <h2 className="text-sm leading-tight font-semibold text-ink">Ассистент</h2>
            {model && <p className="truncate text-[11px] leading-tight text-ink-3">{model}</p>}
          </div>
          <div className="flex shrink-0 items-center">
            {messages.length > 0 && !busy && (
              <button
                onClick={clear}
                aria-label="Начать разговор заново"
                title="Начать разговор заново"
                className="rounded-lg p-2 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
                </svg>
              </button>
            )}
            <CollapseButton id="assistant" />
            <button
              onClick={() => setOpen(false)}
              aria-label="Закрыть ассистента"
              className="rounded-lg p-2 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>

        <div
          ref={list}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
          }}
          aria-live="polite"
          aria-busy={busy}
          className="scroll-thin flex flex-1 flex-col gap-3 overflow-y-auto p-4"
        >
          {messages.length === 0 && ready && (
            <div className="flex flex-col gap-3">
              <p className="text-sm leading-relaxed text-ink-2">
                Спросите о музыкантах и городах на карте: ассистент ответит, покажет нужный жанр, год или город и
                соберёт маршрут тура.
              </p>
              <ul className="flex flex-col items-start gap-1.5">
                {SUGGESTIONS.map((text) => (
                  <li key={text}>
                    <button
                      onClick={() => submit(text)}
                      className="rounded-full border border-line bg-raised px-3 py-1.5 text-left text-xs text-ink-2 -outline-offset-2 hover:border-line-strong hover:text-ink"
                    >
                      {text}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {messages.map((m) =>
            m.role === 'user' ? (
              <p
                key={m.id}
                className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-accent-soft px-3 py-2 text-sm leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere]"
              >
                {m.text}
              </p>
            ) : (
              <Answer key={m.id} message={m} genreName={genreName} />
            ),
          )}

          {(status === 'idle' || status === 'checking') && (
            <p className="text-sm text-ink-3">Проверяю, доступен ли ассистент…</p>
          )}
          {status === 'unavailable' && (
            <div className="flex flex-col items-start gap-2">
              <p className="text-sm leading-relaxed text-ink-2">
                Ассистент сейчас недоступен: сервер не отвечает на его запросы. Попробуйте чуть позже.
              </p>
              <button
                onClick={() => void checkStatus()}
                className="rounded-lg border border-line bg-raised px-2.5 py-1.5 text-xs font-medium text-ink-2 -outline-offset-2 hover:border-line-strong hover:text-ink"
              >
                Проверить снова
              </button>
            </div>
          )}
          {status === 'unconfigured' && (
            <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink-2">
              <p>
                <span className="font-medium text-ink">Ассистент не настроен.</span> Ему нужен ключ языковой модели:
                задайте на сервере переменные <Code>LLM_API_KEY</Code>, <Code>LLM_BASE_URL</Code> и{' '}
                <Code>LLM_MODEL</Code> и перезапустите его. Подробности в README.
              </p>
              <p>
                Инструменты карты работают и без ключа: подключите к своему ИИ-клиенту MCP-сервер по адресу{' '}
                <Code>/mcp</Code>.
              </p>
            </div>
          )}
        </div>

        {ready && <Capabilities disabled={busy} onPick={submit} />}
        {voiceError && (
          <p role="status" className="px-3 pt-2 text-xs text-danger">
            {voiceError}
          </p>
        )}
        <form onSubmit={onSubmit} className={`flex items-end gap-2 p-3 ${ready ? 'pt-2' : 'border-t border-line'}`}>
          <textarea
            ref={input}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            disabled={!ready || busy}
            maxLength={MAX_INPUT}
            rows={2}
            aria-label="Сообщение ассистенту"
            placeholder={ready ? 'Спросите о карте или попросите собрать тур' : 'Ассистент недоступен'}
            className="scroll-thin max-h-32 min-h-[3.25rem] flex-1 resize-none rounded-lg border border-line bg-raised px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent disabled:cursor-not-allowed disabled:opacity-60"
          />
          {busy ? (
            <button
              type="button"
              onClick={stop}
              aria-label="Остановить ответ"
              title="Остановить ответ"
              className="shrink-0 rounded-lg border border-line bg-raised p-2.5 text-ink-2 -outline-offset-2 hover:border-line-strong hover:text-ink"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
                <rect x="7" y="7" width="10" height="10" rx="1" />
              </svg>
            </button>
          ) : (
            <>
            <VoiceButton
              disabled={!ready}
              onInterim={setDraft}
              onError={setVoiceError}
              onFinal={(text) => {
                setDraft('')
                void send(text)
              }}
            />
            <button
              type="submit"
              disabled={!canSend}
              aria-label="Отправить"
              title="Отправить (Enter)"
              className="shrink-0 rounded-lg border border-accent bg-accent-soft p-2.5 text-accent-ink -outline-offset-2 hover:bg-accent-soft-2 disabled:cursor-default disabled:border-line disabled:bg-raised disabled:text-ink-3"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 19V5M5.5 11.5 12 5l6.5 6.5" />
              </svg>
            </button>
            </>
          )}
        </form>
      </aside>
    </Window>
  )
}

function Code({ children }: { children: string }) {
  return <code className="rounded bg-raised px-1 py-0.5 text-xs text-ink">{children}</code>
}

/** The confirmation line for one applied action; '' when there is nothing to say. */
function describe(action: AppliedAction, genreName: (slug: string) => string): string {
  if (action.kind === 'tour') {
    return `${action.dated ? 'Проложил маршрут и расставил даты' : 'Проложил маршрут'}: ${action.count} ${plural(action.count, 'город', 'города', 'городов')}`
  }
  const parts: string[] = []
  if (action.genre !== undefined) parts.push(action.genre ? genreName(action.genre) : 'все жанры')
  if (action.year !== undefined) parts.push(action.year ? `${action.year} год` : 'все годы')
  if (action.city) parts.push(action.city)
  return parts.length > 0 ? `Показал на карте: ${parts.join(', ')}` : ''
}

function Answer({ message: m, genreName }: { message: ChatMessage; genreName: (slug: string) => string }) {
  const confirmations = m.actions.map((a) => describe(a, genreName)).filter(Boolean)
  return (
    <div className="flex flex-col gap-1.5">
      {m.text && <RichText text={m.text} />}
      {m.error && <p className="text-sm leading-relaxed text-danger">{m.error}</p>}

      {confirmations.length > 0 && (
        <ul className="flex flex-col gap-0.5">
          {confirmations.map((line, i) => (
            <li key={i} className="flex items-start gap-1.5 text-xs leading-5 text-accent-ink">
              <svg className="mt-1 shrink-0" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              {line}
            </li>
          ))}
        </ul>
      )}

      {m.pending ? (
        // The steps are for the eye; read aloud one by one they would drown the answer.
        <ul aria-hidden="true" className="flex flex-col gap-0.5 text-xs leading-5 text-ink-3">
          {m.tools.map((title, i) => (
            <li key={i}>{title}…</li>
          ))}
          {m.tools.length === 0 && !m.text && <li>Думаю…</li>}
        </ul>
      ) : (
        <>
          {m.tools.length > 0 && <p className="text-xs leading-5 text-ink-3">Использовано инструментов: {m.tools.length}</p>}
          {m.stopped && <p className="text-xs leading-5 text-ink-3">Ответ остановлен.</p>}
        </>
      )}
    </div>
  )
}
