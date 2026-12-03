import { useState } from 'react'

type Bar = { label: string; value: number; display: string }

/** Single-series bar chart with a hover readout. The parent provides the equivalent data table. */
export function BarChart({ title, bars, summary }: { title: string; bars: Bar[]; summary: string }) {
  const [hovered, setHovered] = useState<Bar | null>(null)
  const max = Math.max(...bars.map((bar) => bar.value), 1)
  const peak = bars.reduce((best, bar) => (bar.value > best.value ? bar : best), bars[0])

  return (
    <figure className="min-w-0">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-sm font-medium text-slate-700">{title}</span>
        <span className="text-sm font-semibold">{summary}</span>
      </figcaption>
      <p className="mb-1 text-xs text-slate-500">{hovered ? `${hovered.label}: ${hovered.display}` : `Peak ${peak.display} on ${peak.label}`}</p>
      <div
        role="img"
        aria-label={`${title}: ${summary}. Peak ${peak.display} on ${peak.label}.`}
        onMouseLeave={() => setHovered(null)}
        className={`flex h-32 items-end border-b border-slate-300 bg-[linear-gradient(to_bottom,var(--color-slate-100)_1px,transparent_1px)] bg-[length:100%_25%] ${bars.length > 90 ? '' : 'gap-0.5'}`}
      >
        {bars.map((bar) => (
          // The full-height column is the hover target, so short bars are as easy to read as tall ones.
          <div key={bar.label} onMouseEnter={() => setHovered(bar)} className="flex h-full min-w-0 flex-1 items-end justify-center hover:bg-slate-100">
            <div className="w-full max-w-6 rounded-t bg-blue-600" style={{ height: `${(bar.value / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div aria-hidden="true" className="mt-1 flex justify-between text-xs text-slate-500">
        <span>{bars[0].label}</span>
        <span>{bars[bars.length - 1].label}</span>
      </div>
    </figure>
  )
}
