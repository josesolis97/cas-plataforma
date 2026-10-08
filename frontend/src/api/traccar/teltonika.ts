// Sensores de equipos Teltonika.
//
// Traccar traduce los IO de Teltonika a atributos con nombre (io72 → temp1, io84 → fuel,
// io89 → fuelLevel) solo si el campo "Modelo" del equipo coincide con FMB/FMC/FMM…
// (por ejemplo FMB920). Si no, llegan crudos como "ioNN" y en enteros sin signo.
// Este módulo lee los crudos como respaldo. Solo se aplica a posiciones del protocolo teltonika:
// el prefijo "io" lo usan otros protocolos con otros significados.

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Entero de 32 bits sin signo → con signo (las temperaturas negativas llegan como 4294967xxx) */
const toSigned32 = (v: number) => (v >= 2 ** 31 ? v - 2 ** 32 : v)

/**
 * Teltonika informa errores del sensor de temperatura con códigos: 3000 no listo,
 * 2000 error de lectura, 4000 no conectado, 5000 falla de ID (÷10 = 300, 200, 400, 500 °C).
 * Los sensores Dallas miden de −55 a 125 °C; lo que está fuera de ese rango se descarta.
 */
export const validTemperature = (c: number | null) => (c !== null && c >= -60 && c <= 130 ? c : null)

export interface TeltonikaSensors {
  temp1: number | null
  fuelLiters: number | null
  fuelPercent: number | null
}

export function teltonikaSensors(a: Record<string, unknown>): TeltonikaSensors {
  const io72 = num(a.io72)
  const io84 = num(a.io84)
  const io89 = num(a.io89)
  // io48: nivel de combustible en % leído por OBD-II (FMB OBD); Traccar no lo traduce
  const io48 = num(a.io48)

  const percent = io89 ?? io48
  return {
    temp1: validTemperature(io72 === null ? null : toSigned32(io72) / 10),
    fuelLiters: io84 === null ? null : io84 / 10,
    fuelPercent: percent !== null && percent >= 0 && percent <= 100 ? percent : null,
  }
}
