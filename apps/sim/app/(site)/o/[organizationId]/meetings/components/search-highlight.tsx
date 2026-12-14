import { escapeRegExp } from '@sim/utils/string'

interface SearchHighlightProps {
  text: string
  searchQuery: string
}

/** `text` with each whitespace-separated term of `searchQuery` in the highlight-match colors. */
export function SearchHighlight({ text, searchQuery }: SearchHighlightProps) {
  const searchTerms = searchQuery
    .trim()
    .split(/\s+/)
    .filter((term) => term.length > 0)
    .map(escapeRegExp)
  if (searchTerms.length === 0) return <span>{text}</span>

  const regex = new RegExp(`(${searchTerms.join('|')})`, 'gi')
  return (
    <span>
      {text.split(regex).map((part, index) => {
        if (!part) return null
        const isMatch = searchTerms.some((term) => new RegExp(term, 'gi').test(part))
        return isMatch ? (
          <span
            key={index}
            className='bg-[var(--highlight-match-bg)] text-[var(--highlight-match-text)]'
          >
            {part}
          </span>
        ) : (
          <span key={index}>{part}</span>
        )
      })}
    </span>
  )
}
