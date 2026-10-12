// Colores que se pueden asignar a un estado o a un rango de un sensor.
// Las clases van escritas completas para que Tailwind las incluya en el CSS.

export const SENSOR_COLORS = ['green', 'red', 'amber', 'blue', 'violet', 'none'] as const
export type SensorColor = (typeof SENSOR_COLORS)[number]

export const isSensorColor = (v: unknown): v is SensorColor => SENSOR_COLORS.includes(v as SensorColor)

interface ColorClasses {
  label: string
  /** Muestra en el selector */
  swatch: string
  /** Texto e ícono */
  text: string
  /** Tarjeta: borde y fondo suave */
  card: string
  /** Recuadro del ícono */
  badge: string
  /** Para instrumentos dibujados (velocímetro, barras); null = sin color */
  hex: string | null
}

export const SENSOR_COLOR_CLASSES: Record<SensorColor, ColorClasses> = {
  green: {
    label: 'Verde',
    swatch: 'bg-green-500',
    text: 'text-green-400',
    card: 'border-green-500/40 bg-green-500/5',
    badge: 'border-green-500/40 bg-green-500/10 text-green-400',
    hex: '#22c55e',
  },
  red: {
    label: 'Rojo',
    swatch: 'bg-red-500',
    text: 'text-red-400',
    card: 'border-red-500/40 bg-red-500/5',
    badge: 'border-red-500/40 bg-red-500/10 text-red-400',
    hex: '#ef4444',
  },
  amber: {
    label: 'Amarillo',
    swatch: 'bg-amber-400',
    text: 'text-amber-300',
    card: 'border-amber-400/40 bg-amber-400/5',
    badge: 'border-amber-400/40 bg-amber-400/10 text-amber-300',
    hex: '#f59e0b',
  },
  blue: {
    label: 'Azul',
    swatch: 'bg-sky-500',
    text: 'text-sky-400',
    card: 'border-sky-500/40 bg-sky-500/5',
    badge: 'border-sky-500/40 bg-sky-500/10 text-sky-400',
    hex: '#0ea5e9',
  },
  violet: {
    label: 'Violeta',
    swatch: 'bg-violet-500',
    text: 'text-violet-400',
    card: 'border-violet-500/40 bg-violet-500/5',
    badge: 'border-violet-500/40 bg-violet-500/10 text-violet-400',
    hex: '#8b5cf6',
  },
  none: {
    label: 'Sin color',
    swatch: 'bg-transparent ring-1 ring-inset ring-line-strong',
    text: '',
    card: '',
    badge: '',
    hex: null,
  },
}

/** Clases para un color; null y "none" no pintan nada */
export const colorClasses = (c: SensorColor | null) => SENSOR_COLOR_CLASSES[c ?? 'none']
