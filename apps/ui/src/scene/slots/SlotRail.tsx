// The glance slots' rail (#391 owns this file and replaces its body). The scene page (#390) mounts
// it once with the shell's slot rects and the saved slots; until #391 lands it draws placeholders.
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface SlotRailProps {
  rects: Rect[]
  slots: { count: number; views: ({ portal: string; view: string } | null)[] }
}

export function SlotRail({ rects }: SlotRailProps) {
  return (
    <>
      {rects.map((r, i) => (
        <div
          key={i}
          style={{
            position: 'absolute',
            left: r.x,
            top: r.y,
            width: r.width,
            height: r.height,
            boxSizing: 'border-box',
            display: 'grid',
            placeItems: 'center',
            border: '1px solid var(--wb-window-border)',
            borderRadius: 'var(--wb-card-radius)',
            background: 'var(--wb-window-bg)',
            color: 'var(--wb-text-muted)',
            font: '13px var(--wb-font-ui)',
          }}
        >
          Slot {i + 1} · Choose in the hub
        </div>
      ))}
    </>
  )
}
