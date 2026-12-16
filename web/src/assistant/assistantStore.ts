import { create } from 'zustand'
import { applyAction, type AppliedAction } from './actions'
import { readEvents } from './stream'
import { useTourStore } from '../tour/tourStore'
import { useMapStore } from '../store'
import { apiUrl } from '../backend'

export const MAX_INPUT = 2000
/**
 * The server takes at most 20 messages. History is sent as whole
 * question–answer pairs plus the new question, so 19 is the most that still
 * starts with a question.
 */
const MAX_SENT = 19

export type ChatMessage = {
  id: number
  role: 'user' | 'assistant'
  text: string
  /** Labels of the tools the agent has started, in order. */
  tools: string[]
  actions: AppliedAction[]
  /** A ready sentence for the user; '' when the answer went well. */
  error: string
  /** The answer is still coming. */
  pending: boolean
  /** The user stopped the answer before it ended. */
  stopped: boolean
}

/**
 * idle: not asked yet; checking: the first request is on its way;
 * unavailable: the server did not answer or does not know the chat.
 */
export type AssistantStatus = 'idle' | 'checking' | 'ready' | 'unconfigured' | 'unavailable'

type AssistantState = {
  open: boolean
  status: AssistantStatus
  /** The model's name as the server reports it; '' when unknown. */
  model: string
  messages: ChatMessage[]
  /** The text being typed, kept here so closing the window does not lose it. */
  draft: string
  busy: boolean

  setOpen: (open: boolean) => void
  setDraft: (draft: string) => void
  checkStatus: () => Promise<void>
  send: (text: string) => Promise<void>
  /** Stops the answer that is coming; what has arrived stays. */
  stop: () => void
  /** Starts the conversation over. */
  clear: () => void
}

// Outside the state: nothing is drawn from them.
let nextId = 1
let controller: AbortController | null = null
let statusRequest = 0

const UNAVAILABLE = 'Ассистент сейчас недоступен. Попробуйте позже.'

function messageForStatus(status: number): string {
  if (status === 400) return 'Сервер не принял сообщение. Попробуйте сформулировать его иначе или короче.'
  if (status === 429) return 'Слишком много запросов. Подождите минуту и попробуйте снова.'
  if (status === 503) return 'Ассистент не настроен на сервере: не задан ключ языковой модели.'
  if (status === 404) return UNAVAILABLE
  return `Сервер ответил ошибкой ${status}. Попробуйте ещё раз чуть позже.`
}

/**
 * The conversation as the server wants it: only questions that got an answer,
 * with their answers. A question whose answer failed or was stopped before
 * any text came would leave two user messages in a row.
 */
function history(messages: ChatMessage[]) {
  const out: { role: 'user' | 'assistant'; content: string }[] = []
  for (let i = 0; i < messages.length - 1; i++) {
    const question = messages[i]
    const answer = messages[i + 1]
    if (question.role !== 'user' || answer.role !== 'assistant' || !answer.text.trim()) continue
    out.push({ role: 'user', content: question.text }, { role: 'assistant', content: answer.text })
  }
  return out
}

export const useAssistantStore = create<AssistantState>((set, get) => {
  const patch = (id: number, change: (m: ChatMessage) => Partial<ChatMessage>) =>
    set((s) => ({ messages: s.messages.map((m) => (m.id === id ? { ...m, ...change(m) } : m)) }))

  return {
    open: false,
    status: 'idle',
    model: '',
    messages: [],
    draft: '',
    busy: false,

    setOpen: (open) => {
      set({ open })
      // Asked on every open, not once: the server may have been restarted with a key since.
      if (open) void get().checkStatus()
    },
    setDraft: (draft) => set({ draft: draft.slice(0, MAX_INPUT) }),

    checkStatus: async () => {
      const request = ++statusRequest
      // What is already known stays on screen during a repeated check, so the window does not blink.
      if (get().status === 'idle' || get().status === 'unavailable') set({ status: 'checking' })
      let next: Pick<AssistantState, 'status' | 'model'> = { status: 'unavailable', model: '' }
      try {
        const res = await fetch(apiUrl('/api/chat/status'))
        // A server built before the assistant answers 404.
        if (res.ok) {
          const data: unknown = await res.json()
          if (data && typeof data === 'object') {
            const d = data as Record<string, unknown>
            next = d.configured === true
              ? { status: 'ready', model: typeof d.model === 'string' ? d.model : '' }
              : { status: 'unconfigured', model: '' }
          }
        }
      } catch {
        // No connection, or not JSON: unavailable either way.
      }
      // Only the answer to the latest check counts.
      if (request === statusRequest) set(next)
    },

    send: async (text) => {
      const content = text.trim().slice(0, MAX_INPUT)
      if (!content || get().busy || get().status !== 'ready') return

      const sent = [...history(get().messages), { role: 'user' as const, content }].slice(-MAX_SENT)
      const base = { tools: [], actions: [], error: '', stopped: false }
      const answerId = nextId + 1
      set((s) => ({
        busy: true,
        messages: [
          ...s.messages,
          { ...base, id: nextId, role: 'user', text: content, pending: false },
          { ...base, id: answerId, role: 'assistant', text: '', pending: true },
        ],
      }))
      nextId += 2

      const abort = new AbortController()
      controller = abort
      let finished = false
      try {
        const res = await fetch(apiUrl('/api/chat'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // What is on screen, so "поставь даты на мой маршрут" has something to
          // refer to. Only ids and codes are sent; the server looks the names up.
          body: JSON.stringify({
            messages: sent,
            context: {
              tour_city_ids: useTourStore.getState().stops.map((c) => c.id),
              genre: useMapStore.getState().genre ?? '',
              year: useMapStore.getState().year ?? 0,
            },
          }),
          signal: abort.signal,
        })

        if (!res.ok) {
          let data: Record<string, unknown> = {}
          try {
            const parsed: unknown = await res.json()
            if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>
          } catch {
            // Not JSON (a proxy's error page, for one): the status alone is used.
          }
          // The window then explains how to set the key and closes the input.
          if (res.status === 503 && data.error === 'not_configured') set({ status: 'unconfigured', model: '' })
          if (res.status === 404) set({ status: 'unavailable', model: '' })
          const message = typeof data.message === 'string' && data.message ? data.message : messageForStatus(res.status)
          patch(answerId, () => ({ error: message }))
          return
        }
        if (!res.body) {
          patch(answerId, () => ({ error: 'Сервер прислал пустой ответ. Попробуйте ещё раз.' }))
          return
        }

        await readEvents(res.body, (event) => {
          if (event.type === 'tool') {
            patch(answerId, (m) => ({ tools: [...m.tools, event.title || event.name || 'Работаю с картой'] }))
          } else if (event.type === 'action') {
            const applied = applyAction(event.action)
            if (applied) patch(answerId, (m) => ({ actions: [...m.actions, applied] }))
          } else if (event.type === 'text') {
            patch(answerId, (m) => ({ text: m.text + event.text }))
          } else if (event.type === 'error') {
            patch(answerId, () => ({ error: event.message || 'Не получилось ответить. Попробуйте ещё раз.' }))
          } else {
            finished = true
          }
        })

        const answer = get().messages.find((m) => m.id === answerId)
        if (!finished && answer && !answer.text && !answer.error) {
          patch(answerId, () => ({ error: 'Ответ оборвался, не начавшись. Попробуйте ещё раз.' }))
        }
      } catch {
        if (abort.signal.aborted) {
          patch(answerId, () => ({ stopped: true }))
        } else {
          const answer = get().messages.find((m) => m.id === answerId)
          patch(answerId, () => ({
            error: answer?.text
              ? 'Связь с сервером прервалась, ответ неполный.'
              : 'Не удалось связаться с сервером. Проверьте соединение и попробуйте ещё раз.',
          }))
        }
      } finally {
        if (controller === abort) controller = null
        patch(answerId, () => ({ pending: false }))
        set({ busy: false })
      }
    },

    stop: () => controller?.abort(),

    clear: () => {
      controller?.abort()
      set({ messages: [] })
    },
  }
})
