import { useQuery } from '@tanstack/react-query'
import { MapPin, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { api } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Input, Label } from '@/components/ui/input'
import { normalizeAddressQuery, type AddressPlace } from '@/lib/addressSearch'
import { errorText } from '@/lib/errors'
import { cn } from '@/lib/utils'

/** Espera tras la última tecla antes de consultar al buscador */
const DEBOUNCE_MS = 400
/** Mismo tope que aplica nginx al texto de búsqueda */
const MAX_QUERY_LENGTH = 200

interface Props {
  onSelect: (place: AddressPlace) => void
}

/** Busca una dirección y ofrece hasta 5 opciones; al elegir una avisa con `onSelect` */
export function AddressSearch({ onSelect }: Props) {
  const uid = useId()
  const listId = `${uid}-list`
  const [text, setText] = useState('')
  const [debounced, setDebounced] = useState('')
  // Texto de la opción elegida: no se vuelve a buscar mientras el campo siga mostrándola
  const [picked, setPicked] = useState<string | null>(null)
  const typed = text === picked ? '' : text
  // Sube cuando se vuelve a escribir la misma búsqueda que falló: otra clave de consulta fuerza un nuevo intento
  const [attempt, setAttempt] = useState(0)
  const failedQuery = useRef<string | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => {
      setDebounced(typed)
      if (failedQuery.current !== null && failedQuery.current === normalizeAddressQuery(typed)) setAttempt((n) => n + 1)
    }, DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [typed])

  const query = normalizeAddressQuery(debounced)
  const search = useQuery({
    queryKey: ['address-search', query, attempt],
    queryFn: ({ signal }) => api.searchAddress(query, signal),
    enabled: query !== '',
    staleTime: 10 * 60_000,
    retry: false,
  })

  useEffect(() => {
    failedQuery.current = search.isError ? query : null
  }, [search.isError, query])

  const places = search.data ?? []
  // Hay algo para buscar pero todavía no se consultó (se sigue escribiendo) o la consulta está en curso
  const waiting = normalizeAddressQuery(typed) !== query || search.isFetching
  const showList = open && query !== '' && !waiting && search.isSuccess
  const empty = showList && places.length === 0
  const failed = open && !waiting && search.isError

  const pick = (place: AddressPlace) => {
    setText(place.label)
    setPicked(place.label)
    setOpen(false)
    onSelect(place)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation()
      setOpen(false)
      return
    }
    // Mientras un IME compone texto, Enter confirma la composición, no elige una opción
    if (e.nativeEvent.isComposing) return
    // Enter dentro del formulario del editor no debe guardar la geocerca
    if (e.key === 'Enter') {
      e.preventDefault()
      if (showList && places[active]) pick(places[active])
      return
    }
    if (!showList || places.length === 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + places.length) % places.length)
    }
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={`${uid}-input`}>Buscar dirección</Label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input
          id={`${uid}-input`}
          role="combobox"
          aria-expanded={showList && places.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={showList && places[active] ? `${uid}-opt-${active}` : undefined}
          autoComplete="off"
          className="pl-9 pr-9"
          placeholder="Av. Corrientes 1000, Buenos Aires"
          maxLength={MAX_QUERY_LENGTH}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            setActive(0)
            setOpen(true)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
        {open && waiting ? (
          <Spinner className="absolute right-3 top-1/2 size-4 -translate-y-1/2" />
        ) : null}
      </div>

      <ul
        id={listId}
        role="listbox"
        aria-label="Direcciones encontradas"
        hidden={!showList || places.length === 0}
        className="overflow-hidden rounded-xl border border-line bg-elevated"
      >
        {places.map((p, i) => (
          <li
            key={p.id}
            id={`${uid}-opt-${i}`}
            role="option"
            aria-selected={i === active}
            // mousedown evita que el input pierda el foco antes del clic
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => pick(p)}
            onMouseMove={() => active !== i && setActive(i)}
            className={cn('flex cursor-pointer items-start gap-2 px-3 py-2 text-xs text-fg', i === active && 'bg-brand/15')}
          >
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
            <span>{p.label}</span>
          </li>
        ))}
      </ul>
      {empty && <p className="px-1 text-xs text-muted">Sin resultados</p>}
      {failed && (
        <p role="alert" className="px-1 text-xs text-red-400">
          {errorText(search.error)}
        </p>
      )}
    </div>
  )
}
