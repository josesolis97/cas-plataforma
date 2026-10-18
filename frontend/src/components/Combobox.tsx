import { ChevronDown, Search } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { shouldCloseMenu, useExclusiveOpen } from '@/lib/popover'
import { cn } from '@/lib/utils'
import { filterOptions, moveActive, placement, type OptionGroup } from './comboboxLogic'
import { fieldClass } from './ui/input'

// Alto deseado del panel (buscador + lista); se recorta al espacio libre de la ventana
const DESIRED_HEIGHT = 320
const MARGIN = 12

interface Props {
  /** Va en el botón, para que un <label htmlFor> siga funcionando */
  id?: string
  name?: string
  value: string
  onChange: (value: string) => void
  groups: OptionGroup[]
  placeholder: string
  required?: boolean
  disabled?: boolean
}

/**
 * Selector con búsqueda, patrón ARIA combobox + listbox. El panel vive en la página (no es el popup del SO:
 * en Chrome, las listas nativas largas se abren en otra ventana y se cierran solas en pantallas de ~768px).
 */
export function Combobox({ id, name, value, onChange, groups, placeholder, required, disabled }: Props) {
  const uid = useId()
  const listId = `${uid}-list`
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState({ side: 'bottom' as 'bottom' | 'top', maxHeight: DESIRED_HEIGHT })

  const shown = useMemo(() => filterOptions(groups, query), [groups, query])
  const flat = useMemo(() => shown.flatMap((g) => g.options), [shown])
  const selected = useMemo(() => groups.flatMap((g) => g.options).find((o) => o.value === value), [groups, value])

  const close = useCallback(() => setOpen(false), [])
  useExclusiveOpen(uid, open, close)

  const show = () => {
    const r = trigger.current!.getBoundingClientRect()
    setPlace(placement(window.innerHeight - r.bottom - MARGIN, r.top - MARGIN, DESIRED_HEIGHT))
    setQuery('')
    setActive(Math.max(0, groups.flatMap((g) => g.options).findIndex((o) => o.value === value)))
    setOpen(true)
  }

  const pick = (v: string) => {
    onChange(v)
    setOpen(false)
    trigger.current?.focus()
  }

  // Afuera o Esc cierran; un diálogo ajeno (en un portal) no debe cerrar el menú, pero el propio sí deja cerrar con un clic afuera
  useEffect(() => {
    if (!open) return
    const onEvent = (e: MouseEvent | KeyboardEvent) => {
      const host = wrap.current?.closest('[role="dialog"]')
      const foreignDialog = [...document.querySelectorAll('[role="dialog"]')].some((d) => d !== host)
      const target = e.target as Node | null
      const ownDialogClick = e.type === 'mousedown' && !!host && !!target && host.contains(target) && !wrap.current?.contains(target)
      if (!ownDialogClick && !shouldCloseMenu(e, wrap.current, foreignDialog)) return
      setOpen(false)
      if (e.type === 'keydown') {
        // En captura y cortando la propagación: el Esc cierra solo el panel, no el diálogo que lo contiene
        e.stopPropagation()
        trigger.current?.focus()
      }
    }
    document.addEventListener('mousedown', onEvent)
    document.addEventListener('keydown', onEvent, true)
    return () => {
      document.removeEventListener('mousedown', onEvent)
      document.removeEventListener('keydown', onEvent, true)
    }
  }, [open])

  useEffect(() => {
    if (open) list.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [open, active, flat])

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault()
      setActive((a) => moveActive(flat.length, a, e.key))
    } else if (e.key === 'Enter') {
      e.preventDefault() // no enviar el formulario
      if (flat[active]) pick(flat[active].value)
    } else if (e.key === 'Tab') {
      trigger.current?.focus()
      setOpen(false)
    }
  }

  const indexOf = new Map(flat.map((o, i) => [o.value, i]))
  return (
    <div ref={wrap} className="relative">
      <button
        ref={trigger}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault()
            show()
          }
        }}
        className={cn(fieldClass, 'flex items-center justify-between gap-2 pr-3 text-left')}
      >
        <span className={cn('truncate', !selected && 'text-faint')}>{selected?.label ?? placeholder}</span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
      {/* Valida el formulario como lo hacía el select nativo: bloquea el envío si está vacío */}
      {(required || name) && (
        <input
          tabIndex={-1}
          aria-hidden
          name={name}
          required={required}
          value={value}
          onChange={() => {}}
          className="pointer-events-none absolute inset-x-0 bottom-0 h-px opacity-0"
        />
      )}
      {open && (
        <div
          style={{ maxHeight: place.maxHeight }}
          className={cn(
            'glass absolute left-0 z-40 flex w-full min-w-64 max-w-[calc(100vw-1.5rem)] animate-fade-in flex-col overflow-hidden rounded-xl',
            place.side === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1',
          )}
        >
          <div className="flex items-center gap-2 border-b border-line px-3">
            <Search className="size-4 shrink-0 text-muted" aria-hidden />
            <input
              autoFocus
              role="combobox"
              aria-label="Buscar"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={flat[active] ? `${uid}-opt-${active}` : undefined}
              aria-autocomplete="list"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActive(0)
              }}
              onKeyDown={onKeyDown}
              placeholder="Buscar…"
              className="h-9 w-full bg-transparent text-sm text-fg placeholder:text-faint focus:outline-none"
            />
          </div>
          <div ref={list} id={listId} role="listbox" aria-label={placeholder} className="min-h-0 flex-1 overflow-y-auto py-1">
            {flat.length === 0 && <p className="px-3 py-2 text-sm text-muted">Sin resultados</p>}
            {shown.map((g, gi) => {
              const items = g.options.map((o) => {
                const i = indexOf.get(o.value)!
                return (
                  <div
                    key={o.value}
                    id={`${uid}-opt-${i}`}
                    role="option"
                    aria-selected={o.value === value}
                    data-active={i === active}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => pick(o.value)}
                    onMouseMove={() => active !== i && setActive(i)}
                    className={cn(
                      'cursor-pointer truncate px-3 py-1.5 text-sm text-fg',
                      i === active && 'bg-brand/15',
                      o.value === value && 'font-medium text-brand',
                    )}
                  >
                    {o.label}
                  </div>
                )
              })
              return g.label ? (
                <div key={g.label} role="group" aria-label={g.label}>
                  <div aria-hidden className="eyebrow px-3 pb-1 pt-2">
                    {g.label}
                  </div>
                  {items}
                </div>
              ) : (
                <div key={`plain-${gi}`} role="group">
                  {items}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
