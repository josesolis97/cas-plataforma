import { CATEGORIES, type Category } from '@/lib/categories'
import { cn } from '@/lib/utils'

/** Ícono de la categoría pintado con el color de texto actual (usa el SVG como máscara) */
export function CategoryIcon({ category, className }: { category: Category; className?: string }) {
  const url = `url("${CATEGORIES[category].icon}")`
  return (
    <span
      aria-hidden
      className={cn('inline-block size-4 shrink-0 bg-current', className)}
      style={{ maskImage: url, WebkitMaskImage: url, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' }}
    />
  )
}
