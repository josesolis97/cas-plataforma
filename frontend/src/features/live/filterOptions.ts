import type { OptionGroup } from '@/components/comboboxLogic'

/** Filtro por grupo: "todos", cada grupo (id, nombre) y al final "sin grupo" */
export function groupFilterOptions(groups: [number, string][], none: string): OptionGroup[] {
  return [
    {
      options: [
        { value: 'all', label: 'Todos los grupos' },
        ...groups.map(([id, name]) => ({ value: String(id), label: name })),
        { value: 'none', label: none },
      ],
    },
  ]
}

/** Filtro por valor (tipo, modelo): "todos", cada valor con su cantidad y al final "sin reportar" */
export function valueFilterOptions(entries: [string, number][], all: string, none: string): OptionGroup[] {
  return [
    {
      options: [
        { value: 'all', label: all },
        ...entries.map(([value, count]) => ({ value, label: `${value} (${count})` })),
        { value: 'none', label: none },
      ],
    },
  ]
}
