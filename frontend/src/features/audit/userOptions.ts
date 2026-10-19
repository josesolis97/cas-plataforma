import type { OptionGroup } from '@/components/comboboxLogic'

/** Opciones del selector de usuario: "todos" y luego cada usuario, en el orden recibido */
export function userOptions(users: { id: number; label: string }[]): OptionGroup[] {
  return [{ options: [{ value: 'all', label: 'Todos los usuarios' }, ...users.map((u) => ({ value: String(u.id), label: u.label }))] }]
}
