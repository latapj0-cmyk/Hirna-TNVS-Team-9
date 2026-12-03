const php = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' })
const count = new Intl.NumberFormat('en-PH', { maximumFractionDigits: 2 })

export const formatPhp = (amount: number): string => php.format(amount)
export const formatNumber = (value: number): string => count.format(value)

export function humanize(code: string): string {
  const text = code.replaceAll('_', ' ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}
