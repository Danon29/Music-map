import type { QueryClient } from '@tanstack/react-query'
import { cityArtistsQuery, type Artist, type City, type Genre } from '../api'
import { distanceKm, routeKm } from './route'
import { EMPTY_PLAN, STATUS_LABELS, useTourStore, type StopPlan } from './tourStore'

/** How many groups are offered per city, here and in the tour window. */
export const SHORTLIST = 3

const STANDARD_NOTE = 'Внесён Минюстом России в реестр иностранных агентов.'

export type SheetStop = {
  order: number
  city: City
  /** Null for the first stop. */
  kmFromPrevious: number | null
  /** The groups founded in the city, most popular first. */
  groups: Artist[]
  /** The owner's date, venue, note and chosen group for this stop. */
  plan: StopPlan
}

/** Everything a tour export shows, gathered once so both formats agree. */
export type TourSheet = {
  /** The owner's name for the tour; '' when not given. */
  title: string
  stops: SheetStop[]
  totalKm: number
  genreName: string | null
  createdAt: Date
  /** Footnotes for the asterisks among the groups, each text once. */
  notes: string[]
}

/** The asterisk is a legal requirement wherever a listed artist is named. */
export const exportName = (a: Artist) => (a.foreign_agent ? `${a.name}*` : a.name)

/**
 * Loads the shortlist of every stop (from the cache when the tour window has
 * already shown it) and puts the route into one structure.
 */
export async function loadSheet(
  queryClient: QueryClient,
  stops: City[],
  genre: string | null,
  genreName: string | null,
): Promise<TourSheet> {
  const lists = await Promise.all(stops.map((city) => queryClient.fetchQuery(cityArtistsQuery(city.id, genre))))
  const { title, plans } = useTourStore.getState()
  const sheetStops = stops.map((city, i): SheetStop => ({
    order: i + 1,
    city,
    kmFromPrevious: i === 0 ? null : distanceKm(stops[i - 1], city),
    // Only groups: see the tour window for why solo artists are left out.
    groups: lists[i].filter((a) => a.kind === 'group').slice(0, SHORTLIST),
    plan: plans[city.id] ?? EMPTY_PLAN,
  }))
  const marked = sheetStops.flatMap((s) => s.groups).filter((a) => a.foreign_agent)
  return {
    title,
    stops: sheetStops,
    totalKm: routeKm(stops),
    genreName,
    createdAt: new Date(),
    notes: [...new Set(marked.map((a) => a.legal_note || STANDARD_NOTE))],
  }
}

const LINK_COLUMNS: [kind: string, title: string][] = [
  ['yandex', 'Яндекс Музыка'],
  ['spotify', 'Spotify'],
  ['youtube', 'YouTube'],
  ['bandcamp', 'Bandcamp'],
  ['vk', 'ВКонтакте'],
  ['telegram', 'Telegram'],
  ['site', 'Сайт'],
]

/**
 * The tour as a table for Excel: one row per group, or one row for a city
 * with no groups. Semicolons and a byte-order mark are what a Russian Excel
 * needs to open the file by double click with the columns and letters intact.
 */
export function toCsv(sheet: TourSheet, genres: Genre[]): string {
  const header = [
    '№',
    'Город',
    'Дата',
    'Площадка',
    'Заметка',
    'Км от предыдущего',
    'Жителей',
    'Группа',
    'На разогрев',
    'Статус',
    'Жанры',
    ...LINK_COLUMNS.map(([, title]) => title),
    'Контакт',
    'Примечание',
  ]
  const genreName = (slug: string) => genres.find((g) => g.slug === slug)?.name ?? slug
  const rows: (string | number)[][] = [header]
  for (const stop of sheet.stops) {
    const cityCells = [
      stop.order,
      stop.city.name,
      stop.plan.date,
      stop.plan.venue,
      stop.plan.note,
      stop.kmFromPrevious === null ? '' : Math.round(stop.kmFromPrevious),
      stop.city.population ?? '',
    ]
    if (stop.groups.length === 0) {
      const why = stop.city.artist_count === 0 ? 'Информации о музыкантах в этом городе нет' : 'Подходящих групп нет'
      rows.push([...cityCells, '', '', '', '', ...LINK_COLUMNS.map(() => ''), '', why])
      continue
    }
    for (const group of stop.groups) {
      const links = Object.fromEntries(group.links.map((l) => [l.kind, l.url]))
      rows.push([
        ...cityCells,
        exportName(group),
        // The status only means something for the group that was chosen.
        group.id === stop.plan.groupId ? 'выбрана' : '',
        group.id === stop.plan.groupId ? STATUS_LABELS[stop.plan.status] : '',
        group.genres.map(genreName).join(', '),
        ...LINK_COLUMNS.map(([kind]) => links[kind] ?? ''),
        group.contact,
        group.foreign_agent ? `* ${group.legal_note || STANDARD_NOTE}` : '',
      ])
    }
  }
  const cell = (value: string | number) => {
    let text = String(value)
    // A cell starting with one of these is run as a formula by Excel; an
    // apostrophe makes it plain text. Names and contacts come from outside.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
    return /[";\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  return '﻿' + rows.map((row) => row.map(cell).join(';')).join('\r\n') + '\r\n'
}

export function downloadText(fileName: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.click()
  URL.revokeObjectURL(url)
}
