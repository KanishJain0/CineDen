import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { companionBase, readPair } from './engine/pair'
import { describe, runSpike1, type Spike1Result } from './engine/loopback'

const FRACTIONS = [0.25, 0.5, 0.75]

function Row({ label, ok, detail }: { label: string; ok: boolean | null; detail: string }) {
  const colour = ok === null ? 'inherit' : ok ? '#6FBF8B' : '#E5674F'
  return (
    <tr>
      <td style={{ padding: '4px 12px 4px 0', color: colour, whiteSpace: 'nowrap' }}>{ok === null ? '·' : ok ? 'pass' : 'FAIL'}</td>
      <td style={{ padding: '4px 12px 4px 0', whiteSpace: 'nowrap' }}>{label}</td>
      <td style={{ padding: '4px 0', opacity: 0.75, fontFamily: 'ui-monospace, monospace', fontSize: 12 }}>{detail}</td>
    </tr>
  )
}

function Spike1() {
  const [pair] = useState(() => {
    try {
      return { value: readPair(location.hash), error: null as string | null }
    } catch (error) {
      return { value: null, error: describe(error) }
    }
  })

  const [log, setLog] = useState<string[]>([])
  const [result, setResult] = useState<Spike1Result | null>(null)
  const [running, setRunning] = useState(false)

  useEffect(() => {
    if (!pair.value) return
    let cancelled = false
    setRunning(true)
    const lines: string[] = []
    runSpike1(pair.value, (line) => {
      lines.push(line)
      if (!cancelled) setLog([...lines])
    }, FRACTIONS).then((value) => {
      if (cancelled) return
      setResult(value)
      setRunning(false)
      ;(window as unknown as { __spike1?: unknown }).__spike1 = { pair: pair.value, result: value, log: lines }
    })
    return () => {
      cancelled = true
    }
  }, [])

  if (!pair.value) {
    return (
      <main style={page}>
        <h1 style={heading}>Spike 1 — loopback byte ranges</h1>
        <p style={{ color: '#E5674F' }}>{pair.error}</p>
        <p style={{ opacity: 0.75 }}>
          Run the companion app against a file and open the link it prints. The link carries a port and a 128-bit token in the
          fragment.
        </p>
      </main>
    )
  }

  const stat = result?.stat ?? null
  const videoSrc = companionBase(pair.value) + '/file'

  return (
    <main style={page}>
      <h1 style={heading}>Spike 1 — loopback byte ranges</h1>
      <p style={{ opacity: 0.75, marginTop: 0 }}>
        {stat ? `${stat.name} · ${(stat.size / 1024 ** 3).toFixed(2)} GB · ${stat.mime}` : running ? 'contacting the companion app…' : 'no stat'}
      </p>

      <table style={{ borderCollapse: 'collapse', fontSize: 13, marginBottom: 16 }}>
        <tbody>
          <Row label="health" ok={result ? result.health?.ok === true : null} detail={result?.health ? `protocol ${result.health.protocol} · ${result.health.platform}` : '—'} />
          <Row label="stat" ok={result ? Boolean(result.stat) : null} detail={result?.stat ? `${result.stat.mime}` : '—'} />
          {result?.ranges.map((check) => (
            <Row
              key={check.label}
              label={`range ${check.label}`}
              ok={check.error || check.match === false ? false : check.match === true ? true : null}
              detail={`${check.requested} → ${check.status} · ${check.bytes} bytes · ${check.contentRange}${check.match === false ? ' · sha mismatch' : ''}${check.error ? ` · ${check.error}` : ''}`}
            />
          ))}
          <Row
            label="unsatisfiable range"
            ok={result?.unsatisfiable ? result.unsatisfiable.status === 416 : null}
            detail={result?.unsatisfiable ? `${result.unsatisfiable.status} · ${result.unsatisfiable.contentRange}` : '—'}
          />
          <Row
            label="media playback"
            ok={result?.playback ? (result.playback.error ? false : true) : null}
            detail={
              result?.playback
                ? `${result.playback.width}×${result.playback.height} · first frame ${result.playback.firstFrameMs?.toFixed(0) ?? '—'} ms · canplay ${result.playback.canPlayMs?.toFixed(0) ?? '—'} ms${
                    result.playback.error ? ` · ${result.playback.error}` : ''
                  }`
                : '—'
            }
          />
          {(result?.playback?.seeks ?? []).map((seek) => (
            <Row key={seek.fraction} label={`seek ${(seek.fraction * 100).toFixed(0)}%`} ok={seek.ms > 0} detail={`target ${seek.target.toFixed(2)} s → landed ${seek.landed.toFixed(2)} s in ${seek.ms.toFixed(0)} ms`} />
          ))}
        </tbody>
      </table>

      <h2 style={{ fontSize: 13, margin: '8px 0 4px', opacity: 0.7 }}>Log</h2>
      <pre style={{ fontSize: 12, background: '#131317', padding: 12, overflowX: 'auto', maxHeight: 240 }}>{log.join('\n')}</pre>

      {result?.errors.length ? (
        <pre style={{ fontSize: 12, background: '#1B1B20', color: '#E5674F', padding: 12, whiteSpace: 'pre-wrap' }}>{result.errors.join('\n')}</pre>
      ) : null}

      <h2 style={{ fontSize: 13, margin: '16px 0 4px', opacity: 0.7 }}>The file, played straight from the companion app</h2>
      <video src={videoSrc} controls muted style={{ width: '100%', maxWidth: 640, background: '#000' }} />
    </main>
  )
}

const page: React.CSSProperties = {
  fontFamily: 'system-ui, sans-serif',
  fontSize: 14,
  lineHeight: 1.5,
  padding: 24,
  maxWidth: 900,
  background: '#0B0B0D',
  color: '#EDEDEF',
  minHeight: '100vh',
}

const heading: React.CSSProperties = { fontSize: 18, margin: '0 0 8px' }

createRoot(document.getElementById('root')!).render(<Spike1 />)
