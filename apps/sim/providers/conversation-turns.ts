/**
 * Puts `prompt` before every reply that answers nothing, because it comes first or follows another
 * reply. Providers refuse turns that do not alternate, and memory keeps no message for a turn that
 * had none. System messages are sent apart from the turns, so they do not count.
 */
export function promptUnansweredReplies<T extends { role?: string }>(
  turns: T[],
  replyRole: string,
  prompt: T
): void {
  let previousRole: string | undefined
  for (const turn of turns.splice(0)) {
    if (turn.role === replyRole && (!previousRole || previousRole === replyRole)) turns.push(prompt)
    if (turn.role !== 'system') previousRole = turn.role
    turns.push(turn)
  }
}
