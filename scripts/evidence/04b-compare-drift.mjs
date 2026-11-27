// §28.15 — compare two tabs' playheads sampled with 04-drift.js.
//
// usage: node scripts/evidence/04b-compare-drift.mjs host.csv viewer.csv [second-viewer.csv]
//
// For every sample in a viewer's CSV the host's playhead is interpolated at the same
// absolute millisecond, and the difference is reported in ms. Positive means the viewer
// is behind the host.
//
// Rows taken while either tab was hidden are dropped and counted (§28.4: a hidden tab
// can suspend its media element, and the pause then reads as drift).
//
// Figures this produced in M0 (§28.15): +45 ms for one viewer; +70 ms (Sam) and +94 ms
// (Kim) before a pause, +77..92 and +88..96 after resuming.
import { readFileSync } from 'node:fs'

function load(path) {
  const rows = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .slice(1)
    .map((line) => {
      const [at, time, paused, hidden] = line.split(',')
      return { at: Number(at), time: Number(time), paused: Number(paused) === 1, hidden: Number(hidden) === 1 }
    })
    .filter((row) => Number.isFinite(row.at) && Number.isFinite(row.time))
  if (!rows.length) throw new Error(`${path}: no samples`)
  rows.sort((a, b) => a.at - b.at)
  return rows
}

function atTime(rows, at) {
  if (at <= rows[0].at) return rows[0].time
  const last = rows[rows.length - 1]
  if (at >= last.at) return last.time
  let lo = 0
  let hi = rows.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (rows[mid].at <= at) lo = mid
    else hi = mid
  }
  const a = rows[lo]
  const b = rows[hi]
  const span = b.at - a.at || 1
  return a.time + ((at - a.at) / span) * (b.time - a.time)
}

/** Nearest host sample, so a hidden host tab is caught even though sample times differ by ms. */
function nearest(rows, at, tolerance = 1000) {
  let best = null
  for (const row of rows) {
    const distance = Math.abs(row.at - at)
    if (distance <= tolerance && (!best || distance < Math.abs(best.at - at))) best = row
  }
  return best
}

const [hostPath, ...viewerPaths] = process.argv.slice(2)
if (!hostPath || !viewerPaths.length) {
  console.error('usage: node 04b-compare-drift.mjs host.csv viewer.csv [viewer2.csv ...]')
  process.exit(2)
}

const host = load(hostPath)

for (const path of viewerPaths) {
  const viewer = load(path)
  const deltas = []
  let dropped = 0
  for (const row of viewer) {
    const hostTime = atTime(host, row.at)
    const hostRow = nearest(host, row.at)
    if (row.hidden || (hostRow && hostRow.hidden)) {
      dropped += 1
      continue
    }
    deltas.push({ ms: (hostTime - row.time) * 1000, fromWall: row.at - viewer[0].at })
  }
  if (!deltas.length) {
    console.log(`${path}: every sample was hidden — discarded`)
    continue
  }
  const sorted = [...deltas].sort((a, b) => a.ms - b.ms)
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].ms
  const worst = deltas.reduce((max, d) => (Math.abs(d.ms) > Math.abs(max.ms) ? d : max), deltas[0])
  console.log(
    [
      `${path} vs ${hostPath}`,
      `  samples      ${deltas.length}${dropped ? ` (${dropped} hidden, discarded)` : ''}`,
      `  median       ${pick(0.5).toFixed(0)} ms`,
      `  p10–p90      ${pick(0.1).toFixed(0)} … ${pick(0.9).toFixed(0)} ms`,
      `  worst        ${worst.ms.toFixed(0)} ms at ${(worst.fromWall / 1000).toFixed(1)} s into the window`,
      `  behind host  ${deltas.filter((d) => d.ms > 0).length} of ${deltas.length} samples`,
    ].join('\n'),
  )
}
