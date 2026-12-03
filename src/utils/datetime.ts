export const TIME_ZONE = 'Asia/Manila'

const dateParts = new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
const dateTime = new Intl.DateTimeFormat('en-PH', { timeZone: TIME_ZONE, dateStyle: 'medium', timeStyle: 'short' })
const dateOnly = new Intl.DateTimeFormat('en-PH', { timeZone: TIME_ZONE, dateStyle: 'medium' })

/** Calendar date in Manila as YYYY-MM-DD. */
export function manilaDate(instant: Date | string): string {
  return dateParts.format(new Date(instant))
}

/** UTC instant of Manila midnight (Manila is UTC+8 with no daylight saving). */
export function manilaDayStartIso(date: string): string {
  return new Date(`${date}T00:00:00+08:00`).toISOString()
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

export function formatDateTime(instant: string | Date): string {
  return dateTime.format(new Date(instant))
}

export function formatDate(date: string): string {
  return dateOnly.format(new Date(`${date}T00:00:00+08:00`))
}
