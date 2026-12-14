import { useEffect, useRef, useState } from 'react'

// The browser's speech recognition is not in TypeScript's DOM types, and
// Chrome still ships it with a prefix. Only what is used here is described.
type Recognition = {
  lang: string
  interimResults: boolean
  continuous: boolean
  start: () => void
  abort: () => void
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}

function recognitionClass(): (new () => Recognition) | null {
  const w = window as unknown as Record<string, unknown>
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => Recognition) | null
}

const ERRORS: Record<string, string> = {
  'not-allowed': 'Браузер не дал доступ к микрофону. Разрешите его в настройках сайта.',
  'service-not-allowed': 'Браузер не дал доступ к распознаванию речи.',
  'audio-capture': 'Микрофон не найден.',
  network: 'Распознавание речи недоступно: нет связи с сервисом браузера.',
  'no-speech': 'Ничего не слышно. Нажмите на микрофон и скажите ещё раз.',
}

/**
 * A microphone button: the visitor speaks, the words appear in the input as
 * they are recognised, and the finished phrase is sent as a message. It
 * renders nothing in a browser without speech recognition. The recognition
 * is done by the browser's own service, which may send the audio to its
 * maker's servers; the page itself records nothing.
 */
export default function VoiceButton({
  disabled,
  onInterim,
  onFinal,
  onError,
}: {
  disabled: boolean
  /** The phrase so far, while the visitor is still speaking. */
  onInterim: (text: string) => void
  onFinal: (text: string) => void
  /** A ready message for the visitor; '' clears the previous one. */
  onError: (message: string) => void
}) {
  const [listening, setListening] = useState(false)
  const recognition = useRef<Recognition | null>(null)
  const Class = recognitionClass()

  // Leaving the window must release the microphone.
  useEffect(() => () => recognition.current?.abort(), [])

  if (!Class) return null

  const start = () => {
    const r = new Class()
    r.lang = 'ru-RU'
    r.interimResults = true
    r.continuous = false
    let finished = ''
    r.onresult = (event) => {
      const parts = Array.from(event.results)
      const text = parts
        .map((p) => p[0].transcript)
        .join(' ')
        .trim()
      if (parts.length > 0 && parts.every((p) => p.isFinal)) finished = text
      else onInterim(text)
    }
    r.onerror = (event) => {
      // "aborted" is our own stop, not a failure.
      if (event.error !== 'aborted') onError(ERRORS[event.error] ?? 'Распознать речь не удалось. Попробуйте ещё раз.')
    }
    r.onend = () => {
      setListening(false)
      recognition.current = null
      if (finished) onFinal(finished)
    }
    recognition.current = r
    onError('')
    try {
      r.start()
      setListening(true)
    } catch {
      onError('Распознавание речи не запустилось. Попробуйте ещё раз.')
    }
  }

  return (
    <button
      type="button"
      onClick={() => (listening ? recognition.current?.abort() : start())}
      disabled={disabled && !listening}
      aria-pressed={listening}
      aria-label={listening ? 'Остановить запись' : 'Сказать голосом'}
      title={listening ? 'Слушаю… нажмите, чтобы отменить' : 'Сказать голосом'}
      className={`shrink-0 rounded-lg border p-2.5 -outline-offset-2 disabled:cursor-default disabled:opacity-50 ${
        listening
          ? 'animate-pulse border-accent bg-accent-soft text-accent-ink'
          : 'border-line bg-raised text-ink-2 hover:border-line-strong hover:text-ink'
      }`}
    >
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="3" width="6" height="11" rx="3" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </svg>
    </button>
  )
}
