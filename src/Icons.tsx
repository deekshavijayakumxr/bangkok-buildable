export type IconName =
  | 'pin'
  | 'ruler'
  | 'road'
  | 'building'
  | 'scale'
  | 'check'
  | 'cross'
  | 'info'
  | 'cube'
  | 'layers'
  | 'columns'

const PATHS: Record<IconName, string[]> = {
  pin: ['M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z', 'M12 7.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z'],
  ruler: ['M3 17L17 3l4 4L7 21z', 'M7 13l2 2', 'M10 10l2 2', 'M13 7l2 2'],
  road: ['M8 3L5 21', 'M16 3l3 18', 'M12 4v3', 'M12 10.5v3', 'M12 17v3'],
  building: ['M5 21V4h9v17', 'M14 9h5v12', 'M8 8h3', 'M8 12h3', 'M8 16h3', 'M3 21h18'],
  scale: ['M12 3v18', 'M5 7h14', 'M5 7l-2 6a3 3 0 0 0 4 0z', 'M19 7l-2 6a3 3 0 0 0 4 0z', 'M8 21h8'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  cross: ['M6 6l12 12', 'M18 6L6 18'],
  info: ['M12 11v6', 'M12 7.5v.5', 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z'],
  cube: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M12 12l8-4.5', 'M12 12v9', 'M12 12L4 7.5'],
  layers: ['M12 3l9 5-9 5-9-5z', 'M3 13l9 5 9-5'],
  columns: ['M4 5h16v14H4z', 'M12 5v14'],
}

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="icon"
    >
      {PATHS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  )
}