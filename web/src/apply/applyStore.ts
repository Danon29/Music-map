import { create } from 'zustand'
import { apiUrl, hasServer } from '../backend'

/** The links a band can give, in the order they are asked for. `kind` is what the server stores. */
export const LINK_KINDS = [
  { kind: 'yandex', label: 'Яндекс Музыка', placeholder: 'https://music.yandex.ru/artist/…' },
  { kind: 'vk', label: 'ВКонтакте', placeholder: 'https://vk.com/…' },
  { kind: 'telegram', label: 'Telegram', placeholder: 'https://t.me/…' },
  { kind: 'youtube', label: 'YouTube', placeholder: 'https://www.youtube.com/…' },
  { kind: 'spotify', label: 'Spotify', placeholder: 'https://open.spotify.com/artist/…' },
  { kind: 'bandcamp', label: 'Bandcamp', placeholder: 'https://….bandcamp.com' },
  { kind: 'site', label: 'Сайт', placeholder: 'https://…' },
] as const

export type LinkKind = (typeof LINK_KINDS)[number]['kind']
export type FieldKey =
  | 'name'
  | 'kind'
  | 'city'
  | 'genres'
  | 'year'
  | 'description'
  | 'contact'
  | `links.${LinkKind}`

/** The fields as they stand in the form, top to bottom: the first wrong one gets the focus. */
export const FIELD_ORDER: FieldKey[] = [
  'name',
  'kind',
  'city',
  'genres',
  'year',
  'description',
  'contact',
  ...LINK_KINDS.map((l): FieldKey => `links.${l.kind}`),
]

export const MAX_GENRES = 4
export const MAX_DESCRIPTION = 300
export const MIN_YEAR = 1900
/** Read once: a page left open over New Year is not worth a clock in the form. */
export const THIS_YEAR = new Date().getFullYear()

export type ApplyValues = {
  name: string
  kind: 'group' | 'person'
  /** The city as typed; the window resolves it to an id against the list of cities. */
  city: string
  genres: string[]
  /** Kept as text: a number input reports anything it cannot parse as empty, and the mistake would go unnoticed. */
  year: string
  description: string
  contact: string
  links: Record<LinkKind, string>
  openToSupport: boolean
}

export type FieldErrors = Partial<Record<FieldKey, string>>

/** What the window knows about the typed city. */
export type ResolvedCity = { id: number | null; loaded: boolean }

const emptyValues = (): ApplyValues => ({
  name: '',
  kind: 'group',
  city: '',
  genres: [],
  year: '',
  description: '',
  contact: '',
  links: { yandex: '', vk: '', telegram: '', youtube: '', spotify: '', bandcamp: '', site: '' },
  openToSupport: false,
})

export const CITY_UNKNOWN = 'Такого города на карте пока нет. Выберите ближайший из списка.'

// Counted in characters, not UTF-16 units, so the limits agree with the server's for any script.
const length = (s: string) => [...s].length

function validate(v: ApplyValues, city: ResolvedCity): FieldErrors {
  const errors: FieldErrors = {}

  const name = length(v.name.trim())
  if (name === 0) errors.name = 'Укажите название.'
  else if (name < 2 || name > 80) errors.name = 'Название должно быть от 2 до 80 символов.'

  if (!v.city.trim()) errors.city = 'Укажите город.'
  else if (!city.loaded) errors.city = 'Список городов не загрузился. Попробуйте чуть позже.'
  else if (city.id === null) errors.city = CITY_UNKNOWN

  if (v.genres.length === 0) errors.genres = 'Выберите хотя бы один жанр.'
  else if (v.genres.length > MAX_GENRES) errors.genres = `Выберите не больше ${MAX_GENRES} жанров.`

  const year = v.year.trim()
  if (year && !(/^\d{4}$/.test(year) && Number(year) >= MIN_YEAR && Number(year) <= THIS_YEAR)) {
    errors.year = `Укажите год числом от ${MIN_YEAR} до ${THIS_YEAR} или оставьте поле пустым.`
  }

  if (length(v.description.trim()) > MAX_DESCRIPTION) {
    errors.description = `Сократите текст до ${MAX_DESCRIPTION} символов.`
  }

  const contact = length(v.contact.trim())
  if (contact === 0) errors.contact = 'Укажите, как с вами связаться.'
  else if (contact < 3 || contact > 120) errors.contact = 'Контакт должен быть от 3 до 120 символов.'

  for (const { kind } of LINK_KINDS) {
    const url = v.links[kind].trim()
    if (url && !/^https?:\/\//i.test(url)) {
      errors[`links.${kind}`] = 'Ссылка должна начинаться с https:// или http://.'
    }
  }
  return errors
}

function messageForStatus(status: number): string {
  if (status === 400) return 'Сервер не принял заявку. Проверьте поля и попробуйте ещё раз.'
  // The server counts accepted applications, not attempts: trying again at once will not help.
  if (status === 429) return 'С вашего адреса уже отправлено слишком много заявок. Следующую можно будет отправить позже.'
  return `Сервер ответил ошибкой ${status}. Попробуйте ещё раз чуть позже.`
}

type ApplyState = {
  open: boolean
  /**
   * The form lives here and not in the window, so closing the window by
   * mistake does not lose what was typed. It is memory only: nothing is
   * written to storage, and a reload starts clean.
   */
  values: ApplyValues
  errors: FieldErrors
  /** An error that belongs to no field, shown above the submit button. */
  formError: string
  sending: boolean
  /** The last application went through; the window shows the confirmation. */
  sent: boolean

  setOpen: (open: boolean) => void
  /** Links are set one by one with setLink. */
  setValue: <K extends Exclude<keyof ApplyValues, 'links'>>(key: K, value: ApplyValues[K]) => void
  setLink: (kind: LinkKind, url: string) => void
  setError: (key: FieldKey, message: string) => void
  /** Back to an empty form, after the confirmation. */
  again: () => void
  /**
   * Checks the form and sends it. Resolves to the first field that has an
   * error, for the window to focus, or null when there is none.
   */
  submit: (city: ResolvedCity) => Promise<FieldKey | null>
}

export const useApplyStore = create<ApplyState>((set, get) => {
  // An edited field drops its error: the message was about the old text.
  const without = (errors: FieldErrors, key: FieldKey): FieldErrors => {
    if (!(key in errors)) return errors
    const next = { ...errors }
    delete next[key]
    return next
  }

  return {
    open: false,
    values: emptyValues(),
    errors: {},
    formError: '',
    sending: false,
    sent: false,

    // The confirmation is shown once: the window reopens with the form.
    setOpen: (open) => set((s) => ({ open, sent: open ? s.sent : false })),
    setValue: (key, value) =>
      set((s) => ({
        values: { ...s.values, [key]: value },
        errors: key === 'openToSupport' ? s.errors : without(s.errors, key),
      })),
    setLink: (kind, url) =>
      set((s) => ({
        values: { ...s.values, links: { ...s.values.links, [kind]: url } },
        errors: without(s.errors, `links.${kind}`),
      })),
    setError: (key, message) => set((s) => ({ errors: { ...s.errors, [key]: message } })),
    again: () => set({ sent: false, errors: {}, formError: '' }),

    submit: async (city) => {
      if (get().sending) return null
      const v = get().values
      const errors = validate(v, city)
      const first = FIELD_ORDER.find((key) => errors[key])
      if (first) {
        set({ errors, formError: '' })
        return first
      }

      const links: Partial<Record<LinkKind, string>> = {}
      for (const { kind } of LINK_KINDS) {
        const url = v.links[kind].trim()
        if (url) links[kind] = url
      }
      const body = {
        name: v.name.trim(),
        kind: v.kind,
        city_id: city.id,
        genres: v.genres,
        year: v.year.trim() ? Number(v.year.trim()) : null,
        description: v.description.trim(),
        contact: v.contact.trim(),
        links,
        open_to_support: v.openToSupport,
      }

      set({ sending: true, errors: {}, formError: '' })
      try {
        // A copy of the site on a static hosting has no server to take the
        // application, and such a hosting may answer any address with a page
        // and status 200. That must never read as "sent".
        if (!(await hasServer())) {
          set({ formError: 'Эта копия карты работает без сервера и заявки не принимает. Попробуйте позже.' })
          return null
        }
        let res: Response
        try {
          res = await fetch(apiUrl('/api/applications'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          })
        } catch {
          set({ formError: 'Не удалось связаться с сервером. Проверьте соединение и отправьте заявку ещё раз.' })
          return null
        }

        if (res.ok) {
          set({ values: emptyValues(), sent: true })
          return null
        }
        // A server built before the form existed does not know the address.
        if (res.status === 404) {
          set({ formError: 'Заявки сейчас не принимаются. Попробуйте позже.' })
          return null
        }

        let data: Record<string, unknown> = {}
        try {
          const parsed: unknown = await res.json()
          if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>
        } catch {
          // Not JSON (a proxy's error page, for one): the status alone is used.
        }
        const message = typeof data.message === 'string' && data.message ? data.message : messageForStatus(res.status)
        // The server names the city by its id; a duplicate is always about the name.
        const named = res.status === 409 ? 'name' : data.field === 'city_id' ? 'city' : data.field
        const field = FIELD_ORDER.find((key) => key === named)
        if (field) {
          set({ errors: { [field]: message } })
          return field
        }
        set({ formError: message })
        return null
      } finally {
        set({ sending: false })
      }
    },
  }
})
