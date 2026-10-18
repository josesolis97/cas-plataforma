import type { OptionGroup } from '@/components/comboboxLogic'

/** Opciones del selector de geocerca: "todas" y luego cada geocerca, en el orden recibido */
export function geofenceOptions(geofences: { id: number; name: string }[]): OptionGroup[] {
  return [{ options: [{ value: 'all', label: 'Todas las geocercas' }, ...geofences.map((g) => ({ value: String(g.id), label: g.name }))] }]
}
