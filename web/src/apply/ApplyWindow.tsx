import { useMemo, type FormEvent, type ReactNode } from 'react'
import { useCities, useGenres, usePlaces, type City } from '../api'
import CollapseButton from '../panel/CollapseButton'
import Window from '../panel/Window'
import { useMapStore } from '../store'
import {
  CITY_UNKNOWN,
  LINK_KINDS,
  MAX_DESCRIPTION,
  MAX_GENRES,
  MIN_YEAR,
  THIS_YEAR,
  useApplyStore,
  type FieldKey,
} from './applyStore'

const INPUT =
  'h-9 w-full rounded-lg border border-line bg-raised px-3 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent aria-invalid:border-danger'

/** Centred in the part of the map the sidebar leaves free, near the top. */
function initialFrame() {
  const w = window.innerWidth
  const h = window.innerHeight
  const width = Math.min(420, Math.max(300, w - 340 - 24))
  const height = Math.min(620, h - 36)
  return { x: Math.max(12, Math.round(340 + (w - 340 - width) / 2)), y: 24, width, height }
}

// "Ё" is often typed as "е", and the case of a typed name says nothing.
const cityKey = (name: string) => name.trim().toLocaleLowerCase('ru').replaceAll('ё', 'е')

const elementId = (key: FieldKey) => `apply-${key}`

/** Puts the cursor into a field; for a group of buttons, onto the first one that can be pressed. */
function focusField(key: FieldKey) {
  const el = document.getElementById(elementId(key))
  if (!el) return
  const target = el.matches('input, textarea') ? el : el.querySelector<HTMLElement>('button:not(:disabled)')
  target?.focus()
}

export default function ApplyWindow() {
  const open = useApplyStore((s) => s.open)
  const sent = useApplyStore((s) => s.sent)
  const setOpen = useApplyStore((s) => s.setOpen)
  if (!open) return null

  return (
    <Window id="apply" initial={initialFrame} minWidth={320} minHeight={320} mobileClassName="h-[70dvh] w-full shrink-0">
      <aside
        aria-label="Заявка на карту"
        className="flex h-full w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface shadow-panel backdrop-blur-md sm:rounded-2xl"
      >
        <header className="window-drag flex items-center justify-between gap-2 border-b border-line py-2 pr-2 pl-4 sm:cursor-move">
          <h2 className="text-sm leading-tight font-semibold text-ink">Заявка на карту</h2>
          <div className="flex shrink-0 items-center">
            <CollapseButton id="apply" />
            <button
              onClick={() => setOpen(false)}
              aria-label="Закрыть заявку"
              className="rounded-lg p-2 text-ink-2 -outline-offset-2 hover:bg-raised-2 hover:text-ink"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>
        {sent ? <Sent /> : <Form />}
      </aside>
    </Window>
  )
}

function Sent() {
  const again = useApplyStore((s) => s.again)
  return (
    <div role="status" className="scroll-thin flex flex-1 flex-col items-start gap-3 overflow-y-auto p-4">
      <h3 className="text-base font-semibold text-ink">Заявка отправлена</h3>
      <p className="text-sm leading-relaxed text-ink-2">
        Спасибо! Мы проверим заявку, и после модерации вы появитесь на карте в своём городе.
      </p>
      <button
        // The submit button is gone with the form; the focus goes to what replaced it.
        autoFocus
        onClick={again}
        className="h-9 rounded-lg border border-line bg-raised px-3 text-sm text-ink-2 hover:border-line-strong hover:text-ink"
      >
        Отправить ещё одну
      </button>
    </div>
  )
}

function Form() {
  const values = useApplyStore((s) => s.values)
  const errors = useApplyStore((s) => s.errors)
  const formError = useApplyStore((s) => s.formError)
  const sending = useApplyStore((s) => s.sending)
  const setValue = useApplyStore((s) => s.setValue)
  const setLink = useApplyStore((s) => s.setLink)
  const setError = useApplyStore((s) => s.setError)
  const submit = useApplyStore((s) => s.submit)

  const country = useMapStore((s) => s.country)
  const { data: genreList = [] } = useGenres(country)
  // Cities that already have artists, and the big ones that have none yet.
  const { data: withArtists } = useCities(country, null, { allYears: true })
  const { data: places } = usePlaces(country)

  const cities = useMemo(() => {
    const byId = new Map<number, City>()
    for (const c of [...(places ?? []), ...(withArtists ?? [])]) byId.set(c.id, c)
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  }, [places, withArtists])
  // A datalist holds names only, so cities that share a name become one option.
  const cityNames = useMemo(() => [...new Set(cities.map((c) => c.name))], [cities])

  /** The city the typed text names, or null. Of namesakes the biggest is taken: it is the likelier one. */
  const resolveCity = (text: string): City | null => {
    const key = cityKey(text)
    if (!key) return null
    const size = (c: City) => c.population ?? 0
    return (
      cities
        .filter((c) => cityKey(c.name) === key)
        .sort((a, b) => size(b) - size(a) || b.artist_count - a.artist_count)[0] ?? null
    )
  }

  // "Другое" goes last: it is for those whom nothing else fits.
  const genres = [...genreList.filter((g) => g.slug !== 'other'), ...genreList.filter((g) => g.slug === 'other')]
  const full = values.genres.length >= MAX_GENRES
  const toggleGenre = (slug: string) =>
    setValue(
      'genres',
      values.genres.includes(slug) ? values.genres.filter((s) => s !== slug) : [...values.genres, slug],
    )

  const group = values.kind === 'group'

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const wrong = await submit({ id: resolveCity(values.city)?.id ?? null, loaded: cities.length > 0 })
    if (wrong) focusField(wrong)
  }

  /** The ids of the texts that describe a field, for aria-describedby. */
  const describedBy = (key: FieldKey, ...extra: string[]) =>
    [...extra.map((part) => `${elementId(key)}-${part}`), errors[key] ? `${elementId(key)}-error` : '']
      .filter(Boolean)
      .join(' ') || undefined

  return (
    // The browser's own checks are off: they stop at the first field and say nothing about the rest.
    <form noValidate onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
      <div className="scroll-thin flex flex-1 flex-col gap-4 overflow-y-auto p-4">
        <Field id="name" label="Название" required error={errors.name}>
          <input
            id={elementId('name')}
            value={values.name}
            onChange={(e) => setValue('name', e.target.value)}
            autoComplete="off"
            aria-required="true"
            aria-invalid={!!errors.name}
            aria-describedby={describedBy('name')}
            className={INPUT}
          />
        </Field>

        <div>
          <span id="apply-kind-label" className="mb-1 block text-sm font-medium text-ink">
            Кто вы
          </span>
          <div
            id={elementId('kind')}
            role="group"
            aria-labelledby="apply-kind-label"
            aria-describedby={describedBy('kind')}
            className="flex h-9 overflow-hidden rounded-lg border border-line text-sm"
          >
            {(
              [
                ['group', 'Группа'],
                ['person', 'Сольный исполнитель'],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                onClick={() => setValue('kind', kind)}
                aria-pressed={values.kind === kind}
                className={`flex-1 px-2 -outline-offset-2 ${
                  values.kind === kind ? 'bg-raised-2 font-medium text-ink' : 'text-ink-2 hover:bg-raised'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <FieldError id="kind" message={errors.kind} />
        </div>

        <Field
          id="city"
          label="Город"
          required
          hint={
            group
              ? 'Где группа базируется сейчас, а не где была основана. Выберите город из списка.'
              : 'Где вы живёте сейчас, а не где родились. Выберите город из списка.'
          }
          error={errors.city}
        >
          <input
            id={elementId('city')}
            list="apply-city-list"
            value={values.city}
            onChange={(e) => setValue('city', e.target.value)}
            // Said as soon as the field is left, not only on submit: the rest of the form is long.
            onBlur={() => {
              if (values.city.trim() && cities.length > 0 && !resolveCity(values.city)) setError('city', CITY_UNKNOWN)
            }}
            autoComplete="off"
            placeholder="Начните вводить название"
            aria-required="true"
            aria-invalid={!!errors.city}
            aria-describedby={describedBy('city', 'hint')}
            className={INPUT}
          />
          <datalist id="apply-city-list">
            {cityNames.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>

        <div>
          <div className="mb-1 flex items-baseline justify-between gap-2">
            <span id="apply-genres-label" className="text-sm font-medium text-ink">
              Жанры <Required />
            </span>
            <span id="apply-genres-hint" className="text-xs text-ink-3">
              {values.genres.length === 0
                ? `от 1 до ${MAX_GENRES}`
                : `выбрано ${values.genres.length} из ${MAX_GENRES}`}
            </span>
          </div>
          <div
            id={elementId('genres')}
            role="group"
            aria-labelledby="apply-genres-label"
            aria-describedby={describedBy('genres', 'hint')}
            className="flex flex-wrap gap-1.5"
          >
            {genres.map((g) => {
              const chosen = values.genres.includes(g.slug)
              return (
                <button
                  key={g.slug}
                  type="button"
                  onClick={() => toggleGenre(g.slug)}
                  aria-pressed={chosen}
                  // With four chosen only a chosen one can be pressed, to take it off.
                  disabled={full && !chosen}
                  className={`flex h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs disabled:cursor-default disabled:opacity-50 ${
                    chosen
                      ? 'border-line-strong bg-raised-2 font-medium text-ink'
                      : 'border-transparent bg-raised text-ink-2 enabled:hover:border-line-strong enabled:hover:text-ink'
                  }`}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full ring-1 ring-line-strong" style={{ background: g.color }} />
                  {g.name}
                </button>
              )
            })}
            {genres.length === 0 && <p className="text-xs text-ink-3">Загружаем жанры…</p>}
          </div>
          <FieldError id="genres" message={errors.genres} />
        </div>

        <Field id="year" label={group ? 'Год основания' : 'На сцене с'} error={errors.year}>
          <input
            id={elementId('year')}
            value={values.year}
            onChange={(e) => setValue('year', e.target.value)}
            inputMode="numeric"
            autoComplete="off"
            placeholder={`${MIN_YEAR}–${THIS_YEAR}`}
            aria-invalid={!!errors.year}
            aria-describedby={describedBy('year')}
            className={INPUT}
          />
        </Field>

        <Field
          id="description"
          label="О себе"
          error={errors.description}
          aside={`${[...values.description].length} из ${MAX_DESCRIPTION}`}
        >
          <textarea
            id={elementId('description')}
            value={values.description}
            onChange={(e) => setValue('description', e.target.value)}
            maxLength={MAX_DESCRIPTION}
            rows={3}
            placeholder="Что играете, чем отличаетесь, где вас можно было слышать"
            aria-invalid={!!errors.description}
            aria-describedby={describedBy('description', 'aside')}
            className="scroll-thin w-full resize-none rounded-lg border border-line bg-raised px-3 py-2 text-sm text-ink outline-none placeholder:text-ink-3 focus:border-accent aria-invalid:border-danger"
          />
        </Field>

        <Field
          id="contact"
          label="Как с вами связаться"
          required
          note="Контакт будет виден на карте всем."
          error={errors.contact}
        >
          <input
            id={elementId('contact')}
            value={values.contact}
            onChange={(e) => setValue('contact', e.target.value)}
            autoComplete="off"
            placeholder="почта, телефон или ник в Telegram"
            aria-required="true"
            aria-invalid={!!errors.contact}
            aria-describedby={describedBy('contact', 'note')}
            className={INPUT}
          />
        </Field>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink">
            Ссылки <span className="font-normal text-ink-3">· где вас послушать, по желанию</span>
          </legend>
          {LINK_KINDS.map(({ kind, label, placeholder }) => {
            const key: FieldKey = `links.${kind}`
            return (
              <div key={kind}>
                <label htmlFor={elementId(key)} className="mb-1 block text-xs text-ink-2">
                  {label}
                </label>
                <input
                  id={elementId(key)}
                  type="url"
                  value={values.links[kind]}
                  onChange={(e) => setLink(kind, e.target.value)}
                  autoComplete="off"
                  placeholder={placeholder}
                  aria-invalid={!!errors[key]}
                  aria-describedby={describedBy(key)}
                  className={INPUT}
                />
                <FieldError id={key} message={errors[key]} />
              </div>
            )
          })}
        </fieldset>

        <div>
          <label className="flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={values.openToSupport}
              onChange={(e) => setValue('openToSupport', e.target.checked)}
              aria-describedby="apply-support-hint"
              className="mt-0.5 h-4 w-4 shrink-0"
            />
            Готовы играть на разогреве
          </label>
          <p id="apply-support-hint" className="mt-1 pl-6 text-xs text-ink-3">
            Таких показываем первыми, когда гастролирующий артист ищет разогрев в вашем городе.
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-2 border-t border-line p-3">
        {formError && (
          <p role="alert" className="text-sm text-danger">
            {formError}
          </p>
        )}
        <button
          type="submit"
          disabled={sending}
          className="h-9 rounded-lg border border-accent bg-accent-soft px-3 text-sm font-medium text-accent-ink -outline-offset-2 hover:bg-accent-soft-2 disabled:cursor-default disabled:opacity-60"
        >
          {sending ? 'Отправляем…' : 'Отправить заявку'}
        </button>
      </div>
    </form>
  )
}

/** Said in words, so that a required field is not told apart by colour alone. */
function Required() {
  return <span className="font-normal text-ink-3">· обязательно</span>
}

function FieldError({ id, message }: { id: FieldKey; message?: string }) {
  if (!message) return null
  return (
    <p id={`${elementId(id)}-error`} className="mt-1 text-xs text-danger">
      {message}
    </p>
  )
}

/** A label above its control, with the texts around it: `hint` under the label, `note` under the control. */
function Field(props: {
  id: FieldKey
  label: string
  required?: boolean
  hint?: string
  note?: string
  /** Small text on the label's line, to the right: a counter. */
  aside?: string
  error?: string
  children: ReactNode
}) {
  const id = elementId(props.id)
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium text-ink">
          {props.label} {props.required && <Required />}
        </label>
        {props.aside && (
          <span id={`${id}-aside`} className="text-xs text-ink-3 tabular-nums">
            {props.aside}
          </span>
        )}
      </div>
      {props.hint && (
        <p id={`${id}-hint`} className="mb-1.5 text-xs text-ink-3">
          {props.hint}
        </p>
      )}
      {props.children}
      <FieldError id={props.id} message={props.error} />
      {props.note && (
        <p id={`${id}-note`} className="mt-1 text-xs text-ink-3">
          {props.note}
        </p>
      )}
    </div>
  )
}
