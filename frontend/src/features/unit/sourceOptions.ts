import type { ComboOption, OptionGroup } from '@/components/comboboxLogic'

/** Opciones de un selector de dato: una opción inicial suelta, secciones con encabezado (las vacías se omiten) y una opción final suelta */
export function sectionedOptions(lead: ComboOption | null, sections: OptionGroup[], tail: ComboOption): OptionGroup[] {
  return [...(lead ? [{ options: [lead] }] : []), ...sections.filter((s) => s.options.length > 0), { options: [tail] }]
}
