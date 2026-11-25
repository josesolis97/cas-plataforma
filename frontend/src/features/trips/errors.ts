import { ApiError } from '@/api'

// Error vocabulary of the cas-docs trips routes. The service answers either `{ error: code }` or, for body validation,
// `{ errors: [{ code, field }] }`. Both end up in a TripsError whose `reason` is the (first) code.

export interface FieldError {
  code: string
  field: string
}

/** Transient refusals: the same request can succeed a moment later (or after reloading). The UI offers "Reintentar". */
export const RETRYABLE_CODES = ['close_in_progress', 'close_busy', 'traccar_unavailable', 'stops_changed'] as const

export const isRetryable = (code: string | null | undefined): boolean => !!code && (RETRYABLE_CODES as readonly string[]).includes(code)

const GENERIC_INVALID = 'Los datos no son válidos. Revisalos e intentá de nuevo.'
const RELOAD = 'La solicitud fue rechazada. Recargá la página e intentá de nuevo.'

const MESSAGES: Record<string, string> = {
  trips_forbidden: 'Tu usuario no tiene habilitado Viajes y remitos.',
  readonly: 'Tu usuario es de solo lectura.',
  not_found: 'El viaje o el remito ya no existe, o no tenés acceso a esta unidad.',
  forbidden_origin: RELOAD,
  trip_open_exists: 'Esta unidad ya tiene un viaje abierto. Cerralo o seguí con ese.',
  trip_closed: 'El viaje ya está cerrado y no se puede modificar.',
  close_in_progress: 'El viaje se está cerrando. Esperá unos segundos y probá de nuevo.',
  close_busy: 'Hay otros cierres en curso. Probá de nuevo en unos segundos.',
  traccar_unavailable: 'No se pudo consultar a Traccar ahora. Probá de nuevo en unos minutos.',
  stops_changed: 'Las paradas cambiaron mientras se cerraba el viaje. Recargá y probá de nuevo.',
  trip_too_long: 'El viaje no puede durar más de 7 días.',
  stop_duplicate: 'Esa geocerca ya es una parada de este viaje.',
  stop_has_remitos: 'La parada tiene remitos asociados. Pasalos a otra parada o al viaje antes de quitarla.',
  too_many_stops: 'Un viaje admite hasta 25 paradas.',
  invalid_stop: 'La parada no es válida para este viaje.',
  invalid_order: 'El orden de las paradas no es válido. Recargá y probá de nuevo.',
  unknown_geofence: 'La geocerca no existe o no tenés acceso a ella.',
  too_many_files: 'El remito ya tiene el máximo de 10 archivos.',
  body_too_large: 'Los datos enviados son demasiado grandes. Reducí el contenido e intentá de nuevo.',
  file_too_large: 'El archivo supera el máximo de 10 MB.',
  unsupported_file: 'El archivo debe ser PDF, JPG o PNG y su contenido tiene que coincidir con ese formato.',
  content_type: 'El archivo debe ser PDF, JPG o PNG.',
  empty_file: 'El archivo está vacío.',
  busy: 'El servidor está recibiendo otras subidas. Probá de nuevo en unos segundos.',
  insufficient_storage: 'No hay espacio de almacenamiento disponible. Avisá a un administrador.',
  invalid_field: 'Alguno de los datos es demasiado largo o no es válido.',
}

/** Spanish message for an `{ error: code }` answer, or undefined when the code is not known */
export function messageForCode(code: string): string | undefined {
  return MESSAGES[code] ?? (code.startsWith('invalid_') ? GENERIC_INVALID : undefined)
}

const WHEN: Record<string, string> = { startedAt: 'inicio', endedAt: 'fin', from: 'desde', to: 'hasta' }

/** Spanish message for the FIRST entry of an `{ errors: [...] }` answer */
export function messageForFieldErrors(errors: readonly FieldError[]): string {
  const first = errors[0]
  if (!first) return GENERIC_INVALID
  const label = WHEN[first.field] ?? first.field
  switch (first.code) {
    case 'trip_too_long':
      return MESSAGES.trip_too_long!
    case 'too_old':
      return 'El inicio no puede ser de hace más de 72 horas.'
    case 'in_future':
      return `La fecha de ${label} no puede ser futura.`
    case 'invalid_date':
      return `La fecha de ${label} no es válida.`
    case 'before_start':
      return 'El fin no puede ser anterior al inicio del viaje.'
    case 'too_many_lines':
      return 'Un remito admite hasta 100 líneas.'
    case 'invalid_quantity':
      return 'La cantidad debe ser mayor que 0 y no superar 1.000.000.'
    case 'pair_required':
      return 'Cargá la temperatura mínima y la máxima, o ninguna de las dos.'
    case 'out_of_range':
      return 'Las temperaturas deben estar entre -40 y 60 °C.'
    case 'invalid_range':
      return first.field.startsWith('lines') ? 'La temperatura mínima no puede superar la máxima.' : 'El rango de fechas no es válido: el máximo es de 31 días.'
    case 'range_required':
      return 'Indicá un rango de fechas (desde y hasta) para ver viajes cerrados.'
    case 'required':
      return 'Falta completar un dato obligatorio.'
    case 'too_long':
      return 'Alguno de los datos es demasiado largo.'
    case 'empty_patch':
      return 'No hay cambios para guardar.'
    default:
      return GENERIC_INVALID
  }
}

/** Error answered by the trips routes; `reason` keeps the code so the UI can decide (retry, reload, field highlight) */
export class TripsError extends ApiError {
  readonly reason: string
  /** Present when the answer was `{ errors: [...] }` */
  readonly fields: FieldError[] | undefined
  constructor(status: number, reason: string, message: string, code: ApiError['code'] = 'server', fields?: FieldError[]) {
    super(status, code, message)
    this.reason = reason
    this.fields = fields
  }
  get retryable(): boolean {
    return isRetryable(this.reason)
  }
}

/** True for a TripsError the user can simply retry (close in progress/busy, Traccar down, stops changed) */
export const isRetryableError = (err: unknown): boolean => err instanceof TripsError && err.retryable
