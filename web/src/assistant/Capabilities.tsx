import { useState } from 'react'

/**
 * What the assistant can do, one line per tool it has on the server, each
 * with a question that uses it. The list is kept here by hand: it is copy
 * for the visitor, not a dump of the tools' own descriptions.
 */
const CAPABILITIES: { title: string; example: string }[] = [
  { title: 'Собрать маршрут тура', example: 'Собери рок-тур на 6 городов, начни с Казани' },
  { title: 'Расставить даты концертов', example: 'Расставь даты на мой маршрут с 12 марта 2027 года, только по выходным' },
  { title: 'Подобрать группы на разогрев', example: 'Кого позвать на разогрев в Екатеринбурге? Нужен метал' },
  { title: 'Найти площадки в городе', example: 'Где можно выступить в Новосибирске?' },
  { title: 'Сравнить города', example: 'В каких городах больше всего хип-хопа на душу населения?' },
  { title: 'Рассказать, что играют в городе', example: 'Чем музыкально выделяется Петрозаводск?' },
  { title: 'Найти артиста', example: 'Найди группу «Сплин»: откуда она и где послушать' },
  { title: 'Показать на карте жанр, год или город', example: 'Покажи на карте панк в 1990 году' },
  { title: 'Назвать жанры и сколько в них артистов', example: 'Какие жанры есть на карте?' },
]

/**
 * A line above the input that opens the list of what the assistant can do.
 * The suggestions of an empty chat disappear after the first message; this
 * stays, so the abilities can be looked up at any point of the conversation.
 */
export default function Capabilities({ disabled, onPick }: { disabled: boolean; onPick: (text: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="border-t border-line">
      {open && (
        // A card of its own, on a different surface and with an accent edge,
        // so it reads as a menu and not as one more message of the chat.
        <div className="mx-2 mt-2 overflow-hidden rounded-xl border border-accent bg-surface-solid shadow-panel">
          <p className="border-b border-line bg-accent-soft px-3 py-1.5 text-[11px] font-medium tracking-wider text-accent-ink uppercase">
            Что умеет ассистент
          </p>
          <ul className="scroll-thin flex max-h-56 flex-col divide-y divide-line overflow-y-auto">
            {CAPABILITIES.map((c) => (
              <li key={c.title}>
                <button
                  disabled={disabled}
                  onClick={() => {
                    setOpen(false)
                    onPick(c.example)
                  }}
                  title="Отправить этот вопрос"
                  className="group flex w-full items-center gap-2 px-3 py-2 text-left -outline-offset-2 hover:bg-raised disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-semibold text-ink">{c.title}</span>
                    <span className="block text-xs text-ink-2">«{c.example}»</span>
                  </span>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-ink-3 group-hover:text-accent-ink">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <button
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-3 pt-2 text-xs text-ink-2 -outline-offset-2 hover:text-ink"
      >
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="currentColor"
          aria-hidden="true"
          className={`shrink-0 transition-transform duration-150 ${open ? 'rotate-90' : ''}`}
        >
          <path d="M3 1l5 4-5 4z" />
        </svg>
        {open ? 'Нажмите на пример, чтобы спросить' : 'Что умеет ассистент'}
      </button>
    </div>
  )
}
