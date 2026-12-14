import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { Genre } from '../api'
import { exportName, type TourSheet } from './export'
import { STATUS_LABELS } from './tourStore'

const LINK_TITLES: Record<string, string> = {
  yandex: 'Яндекс Музыка',
  spotify: 'Spotify',
  youtube: 'YouTube',
  bandcamp: 'Bandcamp',
  vk: 'ВКонтакте',
  telegram: 'Telegram',
  site: 'Сайт',
}

/** "2027-03-14" as "14 марта 2027 г."; noon keeps the day the same in any time zone. */
const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })

const km = (value: number) => `${Math.round(value).toLocaleString('ru-RU')} км`

/**
 * The tour laid out for paper. It is invisible on screen; while printing, the
 * app itself is hidden and only this sheet is left (see the print rules in
 * index.css). The browser's print dialog saves it as a PDF. Addresses are
 * written out in full, because a link cannot be clicked on paper.
 */
export default function TourPrint({
  sheet,
  genres,
  onDone,
}: {
  sheet: TourSheet
  genres: Genre[]
  onDone: () => void
}) {
  useEffect(() => {
    // Print once the sheet is in the page; the dialog blocks until it closes.
    const frame = requestAnimationFrame(() => {
      window.print()
      onDone()
    })
    return () => cancelAnimationFrame(frame)
  }, [sheet, onDone])

  const genreName = (slug: string) => genres.find((g) => g.slug === slug)?.name ?? slug
  const today = sheet.createdAt.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })

  return createPortal(
    <div className="print-sheet">
      <h1>{sheet.title || 'Маршрут тура'}{sheet.genreName ? ` · ${sheet.genreName}` : ''}</h1>
      <p className="print-meta">
        Городов: {sheet.stops.length} · общая длина по прямой: {km(sheet.totalKm)} · составлено {today}
      </p>

      {sheet.stops.map((stop) => (
        <section key={stop.city.id}>
          <h2>
            {stop.order}. {stop.city.name}
            {stop.plan.date && ` — ${longDate(stop.plan.date)}`}
          </h2>
          <p className="print-meta">
            {stop.kmFromPrevious === null ? 'Начало маршрута' : `${km(stop.kmFromPrevious)} от предыдущего города`}
            {stop.city.population ? ` · ${stop.city.population.toLocaleString('ru-RU')} жителей` : ''}
          </p>
          {stop.plan.venue && <p>Площадка: {stop.plan.venue}</p>}
          {stop.plan.note && <p>Заметка: {stop.plan.note}</p>}
          {stop.groups.length === 0 ? (
            <p>
              {stop.city.artist_count === 0
                ? 'Информации о музыкантах в этом городе нет.'
                : 'Подходящих групп в этом городе нет.'}
            </p>
          ) : (
            <>
              <h3>На разогрев: группы, основанные в городе</h3>
              <ul>
                {stop.groups.map((group) => (
                  <li key={group.id}>
                    <strong>{exportName(group)}</strong>
                    {group.id === stop.plan.groupId && (
                      <em> — выбрана на разогрев, статус: {STATUS_LABELS[stop.plan.status].toLowerCase()}</em>
                    )}
                    {group.genres.length > 0 && ` — ${group.genres.map(genreName).join(', ')}`}
                    {group.contact && <div>Контакт: {group.contact}</div>}
                    {group.links
                      .filter((l) => LINK_TITLES[l.kind])
                      .map((l) => (
                        <div key={l.kind}>
                          {LINK_TITLES[l.kind]}: {l.url}
                        </div>
                      ))}
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}

      {sheet.notes.map((note) => (
        <p key={note} className="print-note">
          * {note}
        </p>
      ))}
      <p className="print-note">
        Города указаны по месту основания групп; где группа работает сейчас, в данных нет. Расстояния посчитаны по
        прямой, не по дорогам. Источник данных — Wikidata.
      </p>
    </div>,
    document.body,
  )
}
