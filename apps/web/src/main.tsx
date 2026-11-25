import { createRoot } from 'react-dom/client'
import { APP_NAME } from '@cineden/protocol'

const spikes = [
  {
    href: 'spike1.html',
    title: 'Spike 1 — loopback byte ranges',
    note: 'companion app on 127.0.0.1, three hashed ranges, media playback and seeks',
  },
  {
    href: 'spike2.html?role=host',
    title: 'Spike 2 — host tab',
    note: 'data channel at 16 KiB, reads ranges from the companion app',
  },
  {
    href: 'spike2.html?role=viewer',
    title: 'Spike 2 — viewer tab',
    note: 'Service Worker serves /media/<id> from the data channel',
  },
]

createRoot(document.getElementById('root')!).render(
  <main style={{ fontFamily: 'system-ui, sans-serif', padding: 32, lineHeight: 1.6, maxWidth: 720 }}>
    <h1 style={{ fontSize: 20, marginBottom: 4 }}>{APP_NAME} — M0 spikes</h1>
    <p style={{ marginTop: 0, opacity: 0.7 }}>Debug pages only. Nothing here is the product.</p>
    <ul>
      {spikes.map((spike) => (
        <li key={spike.href} style={{ marginBottom: 8 }}>
          <a href={spike.href}>{spike.title}</a>
          <div style={{ opacity: 0.7, fontSize: 13 }}>{spike.note}</div>
        </li>
      ))}
    </ul>
  </main>,
)
