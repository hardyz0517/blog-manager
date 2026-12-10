const minute = 60
const hour = 60 * minute
const day = 24 * hour

function secondsBetween(start: string, end: number) {
  return Math.floor((end - Date.parse(start)) / 1000)
}

export function elapsed(start: string, end: number) {
  const seconds = secondsBetween(start, end)
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  if (seconds >= hour) return `${Math.floor(seconds / hour)}h ${Math.floor((seconds % hour) / minute)}m`
  if (seconds >= minute) return `${Math.floor(seconds / minute)}m ${seconds % minute}s`
  return `${seconds}s`
}

export function relativeTime(time: string, now: number) {
  const seconds = secondsBetween(time, now)
  if (seconds < minute) return '刚刚'
  if (seconds < hour) return `${Math.floor(seconds / minute)} 分钟前`
  if (seconds < day) return `${Math.floor(seconds / hour)} 小时前`
  return `${Math.floor(seconds / day)} 天前`
}

export function absoluteTime(time: string, now: number) {
  const date = new Date(time)
  const year = date.getFullYear() === new Date(now).getFullYear() ? '' : `${date.getFullYear()}/`
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)
  return `${year}${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

export function firstLine(message: string | null) {
  return message?.split(/\r?\n/, 1)[0].trim()
}
