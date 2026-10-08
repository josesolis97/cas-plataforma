// El geocodificador de Traccar termina la dirección con el código de país ("…, Córdoba, AR").
// Argentina es la mayoría de la flota: se omite. Los demás países se muestran con su nombre
// ("…, Santiago, Chile"), que se lee mejor que el código.

const HOME_COUNTRY = 'AR'
const COUNTRY_CODE = /,\s*([A-Za-z]{2})\s*$/

// Solo países de la región: dos letras al final que no sean uno de estos (por ejemplo "SN", sin número)
// se dejan como están en lugar de traducirlas a un país que no corresponde
const COUNTRIES: Record<string, string> = {
  CL: 'Chile',
  BO: 'Bolivia',
  PY: 'Paraguay',
  UY: 'Uruguay',
  BR: 'Brasil',
  PE: 'Perú',
}

export function formatAddress(raw: string | null | undefined): string | null {
  const address = raw?.trim()
  if (!address) return null
  const m = COUNTRY_CODE.exec(address)
  if (!m) return address
  const code = m[1].toUpperCase()
  const rest = address.slice(0, m.index).trim()
  if (code === HOME_COUNTRY) return rest || null
  const country = COUNTRIES[code]
  return country ? `${rest}, ${country}` : address
}
