import { parseSearchResults, type AddressPlace } from '@/lib/addressSearch'
import { ApiError } from '../types'

// Geocodificación inversa directa contra el Nominatim propio (nginx lo publica en /nominatim/reverse),
// igual que geo.castecnologia.com.ar. El geocodificador de Traccar devuelve el texto ya armado
// ("6562 Leandro N. Alem, …"); Nominatim trae los campos por separado y se arma "calle altura".

interface NominatimAddress {
  road?: string
  house_number?: string
  suburb?: string
  neighbourhood?: string
  city_district?: string
  city?: string
  town?: string
  village?: string
  municipality?: string
  state?: string
}

interface NominatimReverse {
  error?: string
  display_name?: string
  address?: NominatimAddress
}

// 4 decimales ≈ 11 m: puntos cercanos comparten la respuesta cacheada por nginx
const PRECISION = 4

export async function reverseGeocode(lat: number, lng: number, signal?: AbortSignal): Promise<string | null> {
  const q = new URLSearchParams({
    lat: lat.toFixed(PRECISION),
    lon: lng.toFixed(PRECISION),
    format: 'json',
    addressdetails: '1',
    'accept-language': 'es',
  })
  let res: Response
  try {
    res = await fetch(`/nominatim/reverse?${q}`, { headers: { Accept: 'application/json' }, signal })
  } catch {
    throw new ApiError(0, 'network', 'No se pudo conectar con el servidor')
  }
  if (!res.ok) throw new ApiError(res.status, 'server', `Error del geocodificador (${res.status})`)

  let data: NominatimReverse
  try {
    data = (await res.json()) as NominatimReverse
  } catch {
    // Por ejemplo, el index.html de la app si /nominatim no está publicado en ese servidor
    throw new ApiError(res.status, 'server', 'Respuesta inválida del geocodificador')
  }
  // Sin resultado (mar, fuera del área cargada, 0,0…)
  if (data.error) return null

  const a = data.address ?? {}
  const parts = [
    a.road && (a.house_number ? `${a.road} ${a.house_number}` : a.road),
    a.suburb || a.neighbourhood || a.city_district,
    a.city || a.town || a.village || a.municipality,
    a.state,
  ].filter(Boolean)
  if (parts.length) return parts.join(', ')

  // El extracto es solo de Argentina: fuera del país solo viene el nombre del país
  return data.display_name?.split(',').slice(0, 3).join(',').trim() || null
}

/**
 * Búsqueda de direcciones en el Nominatim propio (/nominatim/search). nginx fija el resto de los parámetros
 * (país, cantidad, sesgo al AMBA, idioma), así que solo viaja `q`.
 */
export async function searchAddress(query: string, signal?: AbortSignal): Promise<AddressPlace[]> {
  const q = new URLSearchParams({ q: query })
  let res: Response
  try {
    res = await fetch(`/nominatim/search?${q}`, { headers: { Accept: 'application/json' }, signal })
  } catch (e) {
    if (signal?.aborted) throw e
    throw new ApiError(0, 'network', 'No se pudo conectar con el servidor')
  }
  if (res.status === 429) throw new ApiError(429, 'server', 'Demasiadas búsquedas seguidas. Esperá un momento e intentá de nuevo.')
  if (!res.ok) throw new ApiError(res.status, 'server', `Error del buscador de direcciones (${res.status})`)

  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new ApiError(res.status, 'server', 'Respuesta inválida del buscador de direcciones')
  }
  return parseSearchResults(data)
}
