import type { ConflictDocument } from '../../services/api'

export function assemble(document: ConflictDocument, choices: Partial<Record<number, string>>) {
  return document.blocks.map((block, index) => block.before + (choices[index] ?? block.raw)).join('') + document.tail
}

// The textarea normalizes newlines to LF. Preserve the original bytes in the
// unchanged prefix and suffix, and use the surrounding style for inserted lines.
export function withEditedLineEndings(before: string, edited: string) {
  const normalized = before.replace(/\r\n?/g, '\n')
  let start = 0
  while (start < normalized.length && start < edited.length && normalized[start] === edited[start]) start++
  let oldEnd = normalized.length
  let newEnd = edited.length
  while (oldEnd > start && newEnd > start && normalized[oldEnd - 1] === edited[newEnd - 1]) {
    oldEnd--
    newEnd--
  }
  const offset = (position: number) => {
    let i = 0
    for (let index = 0; index < position; index++) {
      if (before[i] === '\r' && before[i + 1] === '\n') i++
      i++
    }
    return i
  }
  const prefix = offset(start)
  const suffix = offset(oldEnd)
  const newline = before.slice(prefix, suffix).match(/\r\n|\n|\r/)?.[0]
    ?? before.slice(prefix).match(/\r\n|\n|\r/)?.[0]
    ?? before.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  return before.slice(0, prefix) + edited.slice(start, newEnd).replace(/\n/g, newline) + before.slice(suffix)
}
