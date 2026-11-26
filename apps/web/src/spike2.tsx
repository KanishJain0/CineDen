import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { readPair } from './engine/pair'
import { createHost, type Host, type HostStatus } from './engine/host'
import { createViewer, type Viewer, type ViewerStatus } from './engine/viewer'
import { describe } from './engine/loopback'
import { formatBytes } from './engine/meter'

type Role = 'host' | 'viewer'

function StatusLine({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 8, fontSize: 13 }}>
      <span style={{ opacity: 0.65 }}>{label}</span>
      <span style={{ fontFamily: 'ui-monospace, monospace' }}>{value}</span>
    </div>
  )
}

function Spike2() {
  const role = (new URLSearchParams(location.search).get('role') ?? '') as Role | ''
  const videoRef = useRef<HTMLVideoElement>(null)
  const [hostStatus, setHostStatus] = useState<HostStatus | null>(null)
  const [viewerStatus, setViewerStatus] = useState<ViewerStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const handleRef = useRef<Host | Viewer | null>(null)


  useEffect(() => {
    if (!role || !videoRef.current) return
    const video = videoRef.current

    try {
      if (role === 'host') {
        const pair = readPair(location.hash)
        const host = createHost(pair, video, (status) => {
          setHostStatus(status)
          ;(window as unknown as { __spike2?: unknown }).__spike2 = { role, status }
        })
        handleRef.current = host
        void host.startPlayback().catch(() => undefined)
      } else {
        const viewer = createViewer(video, (status) => {
          setViewerStatus(status)
          ;(window as unknown as { __spike2?: unknown }).__spike2 = { role, status }
        })
        handleRef.current = viewer
      }
    } catch (caught) {
      setError(describe(caught))
    }

    return () => {
      handleRef.current?.stop()
      handleRef.current = null
    }
  }, [])

  if (!role) {
    return (
      <main style={page}>
        <h1 style={heading}>Spike 2 — data channel to Service Worker</h1>
        <p style={{ opacity: 0.75 }}>Open this page in two tabs, same origin:</p>
        <ul style={{ fontSize: 13 }}>
          <li>
            <a href="?role=host">?role=host</a> — needs the <code>#pair=</code> fragment the companion app prints
          </li>
          <li>
            <a href="?role=viewer">?role=viewer</a> — no fragment needed
          </li>
        </ul>
      </main>
    )
  }

  return (
    <main style={page}>
      <h1 style={heading}>Spike 2 — {role}</h1>
      {error ? <p style={{ color: '#E5674F' }}>{error}</p> : null}

      {role === 'host' && hostStatus ? (
        <>
          <StatusLine label="state" value={hostStatus.state} />
          <StatusLine label="ranges served" value={String(hostStatus.rangesServed)} />
          <StatusLine label="bytes sent" value={formatBytes(hostStatus.bytesSent)} />
          <StatusLine label="last error" value={hostStatus.lastError ?? 'none'} />
        </>
      ) : null}

      {role === 'viewer' && viewerStatus ? (
        <>
          <StatusLine label="state" value={viewerStatus.state} />
          <StatusLine label="file" value={viewerStatus.size ? `${(viewerStatus.size / 1024 ** 3).toFixed(2)} GB · ${viewerStatus.mime}` : 'waiting for host'} />
          <StatusLine label="ranges served" value={String(viewerStatus.ranges)} />
          <StatusLine label="bytes received" value={formatBytes(viewerStatus.bytesReceived)} />
          <StatusLine label="position" value={`${viewerStatus.position.toFixed(2)} s`} />
          <StatusLine label="drift now" value={`${viewerStatus.driftNowMs.toFixed(0)} ms`} />
          <StatusLine label="drift max" value={`${viewerStatus.driftMaxMs.toFixed(0)} ms`} />
          <StatusLine label="drift samples" value={viewerStatus.driftSamples.length ? viewerStatus.driftSamples.slice(-20).join(' ') : 'none'} />
          <StatusLine label="clock offset / rtt" value={`${viewerStatus.clockOffsetMs.toFixed(1)} / ${viewerStatus.clockRttMs.toFixed(1)} ms`} />
          <StatusLine label="playback rate" value={viewerStatus.rateNow.toFixed(3)} />
          <StatusLine label="soft corrections" value={String(viewerStatus.softCorrections)} />
          <StatusLine label="resyncs" value={String(viewerStatus.resyncs)} />
          <StatusLine label="pause events from host" value={String(viewerStatus.pauseEvents)} />
          <StatusLine label="js heap start" value={formatBytes(viewerStatus.heapStart)} />
          <StatusLine label="js heap now" value={formatBytes(viewerStatus.heapNow)} />
          <StatusLine label="last error" value={viewerStatus.lastError ?? 'none'} />
        </>
      ) : null}

      <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
        <button
          type="button"
          onClick={() => {
            void handleRef.current?.startPlayback().catch((caught) => setError(describe(caught)))
          }}
          style={{ padding: '6px 14px', fontSize: 13 }}
        >
          Play
        </button>
        <button
          type="button"
          onClick={() => handleRef.current?.pausePlayback()}
          style={{ padding: '6px 14px', fontSize: 13 }}
        >
          Pause
        </button>
      </div>

      <video ref={videoRef} controls muted playsInline style={{ marginTop: 12, width: '100%', maxWidth: 640, background: '#000' }} />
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

createRoot(document.getElementById('root')!).render(<Spike2 />)
