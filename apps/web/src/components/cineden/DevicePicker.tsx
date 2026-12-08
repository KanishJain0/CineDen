import { useEffect, useState } from 'react'

/**
 * §28.68: the devices the seat tile's settings choose between. People usually
 * have more than one microphone, camera and speaker, and the browser's own
 * default is not always the one they mean. `''` is the system default.
 *
 * RULES C6 allows this: device names are read only to offer the choice media
 * capture needs, nothing is stored, and the list dies with the tile.
 */
export type Devices = { mic: string; camera: string; speaker: string }

export const NO_DEVICES: Devices = { mic: '', camera: '', speaker: '' }

type Props = {
  value: Devices
  onChange: (next: Devices) => void
}

type Row = { kind: MediaDeviceKind; label: string; key: keyof Devices; fallback: string }

const ROWS: Row[] = [
  { kind: 'audioinput', label: 'Microphone', key: 'mic', fallback: 'Microphone' },
  { kind: 'videoinput', label: 'Camera', key: 'camera', fallback: 'Camera' },
  { kind: 'audiooutput', label: 'Speaker', key: 'speaker', fallback: 'Speaker' },
]

export function DevicePicker({ value, onChange }: Props) {
  const [list, setList] = useState<MediaDeviceInfo[]>([])
  /**
   * A device plugged in while the popover is open has to appear, and one
   * unplugged must not be left chosen: the browser says so on `mediaDevices`,
   * and the list is read again when it does.
   */
  useEffect(() => {
    let alive = true
    const read = () => {
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((all) => {
          if (alive) setList(all)
        })
        .catch(() => undefined)
    }
    read()
    navigator.mediaDevices?.addEventListener('devicechange', read)
    return () => {
      alive = false
      navigator.mediaDevices?.removeEventListener('devicechange', read)
    }
  }, [])

  return (
    <div className="space-y-3">
      {ROWS.map((row) => {
        const options = list.filter((one) => one.kind === row.kind)
        /**
         * §28.71: a page that has not been allowed to use the devices yet gets
         * them back with no id at all, so every entry would mean "the system
         * default" and the select could not change anything. It says that
         * instead of offering a choice that silently does nothing.
         */
        const choosable = options.some((one) => one.deviceId !== '')
        return (
          <label key={row.kind} className="block space-y-1">
            <span className="text-xs text-muted-foreground">{row.label}</span>
            <select
              value={value[row.key]}
              disabled={options.length > 0 && !choosable}
              title={
                options.length > 0 && !choosable
                  ? 'Allow this page to use the ' + row.label.toLowerCase() + ' first; the browser is not naming its devices yet.'
                  : undefined
              }
              onChange={(event) => onChange({ ...value, [row.key]: event.target.value })}
              className="w-full rounded-md border bg-background px-2 py-1.5 text-sm text-foreground disabled:opacity-50"
            >
              <option value="">System default</option>
              {options.map((one, index) => (
                <option key={one.deviceId || index} value={one.deviceId}>
                  {/* A name needs permission; before it is granted, count them. */}
                  {one.label || `${row.fallback} ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        )
      })}
      <p className="text-[11px] text-muted-foreground">
        The browser only names devices once this page is allowed to use them.
      </p>
    </div>
  )
}
