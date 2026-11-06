// Lógica pura de la búsqueda de direcciones: normaliza lo que escribe el usuario antes de enviarlo a Nominatim
// y convierte su respuesta (jsonv2) en opciones legibles.

export interface AddressPlace {
  id: string
  /** Texto corto para mostrar en la lista y para el nombre de la geocerca */
  label: string
  lat: number
  lon: number
}

/** Mínimo de letras o dígitos para buscar */
const MIN_MEANINGFUL_CHARS = 3

const ABBREVIATIONS: Record<string, string> = {
  av: 'Avenida',
  avda: 'Avenida',
  gral: 'General',
  pte: 'Presidente',
  dr: 'Doctor',
  pje: 'Pasaje',
  bv: 'Boulevard',
  bvd: 'Boulevard',
}

// Solo palabras completas: "Avellaneda" no es "Av" + "ellaneda". Sin lookbehind (iOS Safari viejo falla al cargar el módulo):
// el carácter previo se captura y se devuelve. Con punto ("Av.Corrientes") la palabra termina ahí aunque sigan letras.
const ABBREVIATION = new RegExp(
  `(^|[^\\p{L}\\p{N}])(${Object.keys(ABBREVIATIONS).join('|')})(?:(\\.)|(?![\\p{L}\\p{N}]))`,
  'giu',
)

/** Texto a enviar al buscador, o '' si todavía no alcanza para buscar. Nominatim no entiende "Av del Libertador". */
export function normalizeAddressQuery(input: string): string {
  const text = input.replace(/\s+/g, ' ').trim()
  if ((text.match(/[\p{L}\p{N}]/gu) ?? []).length < MIN_MEANINGFUL_CHARS) return ''
  return text.replace(ABBREVIATION, (match: string, before: string, word: string, dot: string | undefined, offset: number) => {
    // "Av.Corrientes": el punto desaparece, así que hay que separar la palabra que sigue
    const next = text[offset + match.length]
    const gap = dot && next && /[\p{L}\p{N}]/u.test(next) ? ' ' : ''
    return `${before}${ABBREVIATIONS[word.toLowerCase()]}${gap}`
  })
}

interface RawAddress {
  road?: unknown
  house_number?: unknown
  suburb?: unknown
  neighbourhood?: unknown
  city_district?: unknown
  city?: unknown
  town?: unknown
  village?: unknown
  municipality?: unknown
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null)

function shortLabel(address: RawAddress | undefined, displayName: string | null): string | null {
  const a = address ?? {}
  const road = text(a.road)
  if (road) {
    const number = text(a.house_number)
    const parts = [
      number ? `${road} ${number}` : road,
      text(a.suburb) ?? text(a.neighbourhood) ?? text(a.city_district),
      text(a.city) ?? text(a.town) ?? text(a.village) ?? text(a.municipality),
    ].filter((p): p is string => p !== null)
    // "Vicente López, Vicente López": barrio y ciudad iguales se muestran una vez
    return parts.filter((p, i) => i === 0 || p.toLowerCase() !== parts[i - 1].toLowerCase()).join(', ')
  }
  return displayName
}

/** Resultados de /search?format=jsonv2 → opciones. Descarta coordenadas inválidas y etiquetas repetidas. */
export function parseSearchResults(json: unknown): AddressPlace[] {
  if (!Array.isArray(json)) return []
  const seen = new Set<string>()
  const places: AddressPlace[] = []
  for (const raw of json as unknown[]) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const lat = typeof r.lat === 'string' || typeof r.lat === 'number' ? Number(r.lat) : NaN
    const lon = typeof r.lon === 'string' || typeof r.lon === 'number' ? Number(r.lon) : NaN
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    const label = shortLabel(
      r.address && typeof r.address === 'object' ? (r.address as RawAddress) : undefined,
      text(r.display_name),
    )
    if (!label || seen.has(label)) continue
    seen.add(label)
    places.push({ id: String(r.place_id ?? `${lat},${lon}`), label, lat, lon })
  }
  return places
}
