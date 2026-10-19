import { ChevronDown, Search } from 'lucide-react'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { shouldCloseMenu, useExclusiveOpen } from '@/lib/popover'
import { cn } from '@/lib/utils'
import { effectiveValue, filterOptions, moveActive, panelRect, selectableOptions, type OptionGroup, type PanelRect } from './comboboxLogic'
import { fieldClass } from './ui/input'

// Alto deseado del panel (buscador + lista); se recorta al espacio libre de la ventana
const DESIRED_HEIGHT = 320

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
  /** Clases extra del botón (p. ej. un alto menor) */
  className?: string
}

/**
 * Selector con búsqueda, patrón ARIA combobox + listbox. El panel vive en la página (no es el popup del SO:
 * en Chrome, las listas nativas largas se abren en otra ventana y se cierran solas en pantallas de ~768px).
 */
export function Combobox({ id, name, value, onChange, groups, placeholder, required, disabled, className }: Props) {
  const uid = useId()
  const listId = `${uid}-list`
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [place, setPlace] = useState<PanelRect>({
    side: 'bottom',
    left: 0,
    width: 256,
    maxHeight: DESIRED_HEIGHT,
  })

  const shown = useMemo(() => filterOptions(groups, query), [groups, query])
  const flat = useMemo(() => selectableOptions(shown), [shown])
  const current = useMemo(() => effectiveValue(value, groups), [groups, value])
  const selected = useMemo(() => groups.flatMap((g) => g.options).find((o) => o.value === current), [groups, current])
  const valueId = `${uid}-value`

  // Nombre accesible = etiqueta del campo + valor elegido (si hay <label for>, se le asigna un id para referenciarla).
  // Se aplica directo al DOM: es sincronizar con un elemento externo, no estado de React
  useEffect(() => {
    const label = id ? [...document.querySelectorAll('label')].find((l) => l.htmlFor === id) : undefined
    if (label && !label.id) label.id = `${uid}-label`
    if (label) {
      trigger.current?.setAttribute('aria-labelledby', `${label.id} ${valueId}`)
      trigger.current?.removeAttribute('aria-label')
    } else {
      trigger.current?.removeAttribute('aria-labelledby')
      trigger.current?.setAttribute('aria-label', `${placeholder}: ${selected?.label ?? 'sin seleccionar'}`)
    }
  }, [id, uid, valueId, placeholder, selected?.label])

  const close = useCallback(() => setOpen(false), [])
  useExclusiveOpen(uid, open, close)

  const reposition = useCallback(() => {
    const r = trigger.current?.getBoundingClientRect()
    if (r) setPlace(panelRect(r, { width: window.innerWidth, height: window.innerHeight }, DESIRED_HEIGHT))
  }, [])

  // El panel es fixed: se recalcula al cambiar el tamaño de la ventana o al hacer scroll en cualquier contenedor
  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', reposition, {
      capture: true,
      passive: true,
    })
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', reposition, { capture: true })
    }
  }, [open, reposition])

  const show = () => {
    reposition()
    setQuery('')
    setActive(
      Math.max(
        0,
        selectableOptions(groups).findIndex((o) => o.value === current),
      ),
    )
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
      // El panel va en un portal en <body>: un clic en él cuenta como adentro
      if (e.type === 'mousedown' && !!target && panel.current?.contains(target)) return
      const ownDialogClick = e.type === 'mousedown' && !!host && !!target && host.contains(target) && !wrap.current?.contains(target)
      if (!ownDialogClick && !shouldCloseMenu(e, wrap.current, foreignDialog)) return
      setOpen(false)
      if (e.type === 'keydown') {
        // En captura y cortando la propagación: el Esc cierra solo el panel, no el diálogo que lo contiene
        e.stopPropagation()
        e.preventDefault()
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
        className={cn(fieldClass, 'flex items-center justify-between gap-2 pr-3 text-left', className)}
      >
        <span id={valueId} className={cn('truncate', (!selected || selected.value === '') && 'text-faint')}>
          {selected?.label ?? placeholder}
        </span>
        <ChevronDown className="size-4 shrink-0 text-muted" aria-hidden />
      </button>
      {/* Valida el formulario como lo hacía el select nativo: bloquea el envío si está vacío */}
      {(required || name) && (
        <input
          tabIndex={-1}
          name={name}
          required={required}
          value={current}
          onChange={() => {}}
          className="sr-only"
        />
      )}
      {open &&
        createPortal(
          <div
            ref={panel}
            data-floating-panel
            style={{
              position: 'fixed',
              top: place.top,
              bottom: place.bottom,
              left: place.left,
              width: place.width,
              maxHeight: place.maxHeight,
            }}
            className={cn('glass z-[60] flex animate-fade-in flex-col overflow-hidden rounded-xl')}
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
                  const i = o.disabled ? -1 : indexOf.get(o.value)!
                  if (o.disabled)
                    return (
                      <div key={o.value} role="option" aria-disabled onMouseDown={(e) => e.preventDefault()} aria-selected={o.value === current} className="truncate px-3 py-1.5 text-sm text-faint">
                        {o.label}
                      </div>
                    )
                  return (
                    <div
                      key={o.value}
                      id={`${uid}-opt-${i}`}
                      role="option"
                      aria-selected={o.value === current}
                      data-active={i === active}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o.value)}
                      onMouseMove={() => active !== i && setActive(i)}
                      className={cn(
                        'cursor-pointer truncate px-3 py-1.5 text-sm text-fg',
                        i === active && 'bg-brand/15',
                        o.value === current && 'font-medium text-brand',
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
          </div>,
          document.body,
        )}
    </div>
  )
}
