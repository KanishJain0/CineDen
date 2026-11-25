type HeapPerformance = Performance & { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }

/** Chrome-only; returns null where the browser does not expose the heap. */
export function heapBytes(): number | null {
  const perf = performance as HeapPerformance
  return perf.memory ? perf.memory.usedJSHeapSize : null
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'not exposed'
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}
