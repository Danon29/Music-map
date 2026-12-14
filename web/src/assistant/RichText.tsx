import type { ReactNode } from 'react'

type Block =
  | { kind: 'p'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: { n: number; text: string }[] }

// A pair of double asterisks around text that does not start or end with a
// space. A third asterisk right after the pair belongs inside: in
// "**Земфира***" the bold part is "Земфира*", the legal mark included.
const BOLD = /\*\*(\S(?:.*?\S)?)\*\*(?!\*)/g

// A markdown link, [text](address). Only http and https addresses become
// links: anything else the model writes (javascript:, data:) stays plain text.
const LINK = /\[([^\]\n]{1,120})\]\((https?:\/\/[^\s)]{1,500})\)/g

/** Links as anchors, with bold allowed around them but not inside. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(LINK)) {
    if (match.index > last) out.push(...bold(text.slice(last, match.index), `t${match.index}`))
    out.push(
      <a
        key={`a${match.index}`}
        href={match[2]}
        target="_blank"
        rel="noopener noreferrer"
        className="text-accent-ink underline underline-offset-2 hover:no-underline"
      >
        {match[1]}
      </a>,
    )
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(...bold(text.slice(last), `t${last}`))
  return out
}

/** Bold spans as elements; everything else, single asterisks included, as plain text. */
function bold(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(BOLD)) {
    if (match.index > last) out.push(text.slice(last, match.index))
    out.push(
      <strong key={`${keyPrefix}-${match.index}`} className="font-semibold">
        {match[1]}
      </strong>,
    )
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

function parse(text: string): Block[] {
  const blocks: Block[] = []
  for (const line of text.split(/\r?\n/)) {
    const prev = blocks[blocks.length - 1]
    const bullet = /^\s*- +(.*)$/.exec(line)
    const numbered = /^\s*(\d{1,3})\. +(.*)$/.exec(line)
    if (bullet) {
      if (prev?.kind === 'ul') prev.items.push(bullet[1])
      else blocks.push({ kind: 'ul', items: [bullet[1]] })
    } else if (numbered) {
      const item = { n: Number(numbered[1]), text: numbered[2] }
      if (prev?.kind === 'ol') prev.items.push(item)
      else blocks.push({ kind: 'ol', items: [item] })
    } else if (!line.trim()) {
      // An empty line ends the paragraph or the list before it.
      if (prev && !(prev.kind === 'p' && prev.lines.length === 0)) blocks.push({ kind: 'p', lines: [] })
    } else if (prev?.kind === 'p') {
      prev.lines.push(line)
    } else {
      blocks.push({ kind: 'p', lines: [line] })
    }
  }
  return blocks.filter((b) => b.kind !== 'p' || b.lines.length > 0)
}

/**
 * The assistant's answer: line breaks, **bold**, [links](https://…) and
 * simple lists, nothing else. The text becomes React nodes, never HTML, so whatever the model
 * writes is shown as text.
 */
export default function RichText({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed text-ink [overflow-wrap:anywhere]">
      {parse(text).map((block, i) => {
        if (block.kind === 'ul') {
          return (
            <ul key={i} className="flex list-disc flex-col gap-1 pl-5 marker:text-ink-3">
              {block.items.map((item, j) => (
                <li key={j}>{inline(item)}</li>
              ))}
            </ul>
          )
        }
        if (block.kind === 'ol') {
          return (
            <ol key={i} className="flex list-decimal flex-col gap-1 pl-6 marker:text-ink-3">
              {block.items.map((item, j) => (
                // The model's own number is kept: a list cut in two by a paragraph goes on counting.
                <li key={j} value={item.n}>
                  {inline(item.text)}
                </li>
              ))}
            </ol>
          )
        }
        return (
          <p key={i}>
            {block.lines.map((line, j) => (
              <span key={j}>
                {j > 0 && <br />}
                {inline(line)}
              </span>
            ))}
          </p>
        )
      })}
    </div>
  )
}
