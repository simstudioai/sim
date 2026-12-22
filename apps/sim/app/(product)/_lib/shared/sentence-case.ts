/** Registry titles are title case and labels are sentence case; an acronym (IDs, GID) keeps its own. */
export function sentenceCase(title: string) {
  return title.replace(/(?<=\s)[A-Z][a-z]+\b/g, (word) => word.toLowerCase())
}
