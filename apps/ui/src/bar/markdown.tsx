// A command reply's light Markdown (#504), read as Telegram's md2html reads it (core's
// telegram/format.ts): **bold**, `code` and "- " bullets; everything else as written. Drawn as
// React text, never as HTML, so a reply can't put markup in the bar.
import type { ReactNode } from 'react'

const INLINE = /(\*\*.+?\*\*|`[^`\n]+`)/g

function inline(line: string): ReactNode[] {
  return line
    .split(INLINE)
    .filter((part) => part !== '')
    .map((part, i) => {
      if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i}>{part.slice(2, -2)}</strong>
      }
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
        return <code key={i}>{part.slice(1, -1)}</code>
      }
      return part
    })
}

export function LightMarkdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={className}>
      {text.split('\n').map((line, i) => {
        const bullet = /^\s*[-*] /.exec(line)
        return (
          <p key={i}>
            {bullet === null ? inline(line) : ['• ', ...inline(line.slice(bullet[0].length))]}
          </p>
        )
      })}
    </div>
  )
}
