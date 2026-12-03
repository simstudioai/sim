/** A count with its noun, grouped for reading: "1 account", "1,204 accounts". */
export function countLabel(count: number, one: string, many = `${one}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}
