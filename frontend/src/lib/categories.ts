// Categorías de unidad, las mismas que ofrece Traccar en el campo "category" del equipo.
// Íconos: Material Symbols (Apache 2.0), igual que la web oficial de Traccar.
import animal from '@material-symbols/svg-600/outlined/pets.svg'
import bicycle from '@material-symbols/svg-600/outlined/directions_bike.svg'
import boat from '@material-symbols/svg-600/outlined/sailing.svg'
import bus from '@material-symbols/svg-600/outlined/directions_bus.svg'
import car from '@material-symbols/svg-600/outlined/directions_car.svg'
import camper from '@material-symbols/svg-600/outlined/rv_hookup.svg'
import crane from '@material-symbols/svg-600/outlined/precision_manufacturing.svg'
import fallback from '@material-symbols/svg-600/outlined/location_on.svg'
import helicopter from '@material-symbols/svg-600/outlined/helicopter.svg'
import motorcycle from '@material-symbols/svg-600/outlined/motorcycle.svg'
import person from '@material-symbols/svg-600/outlined/person.svg'
import plane from '@material-symbols/svg-600/outlined/flight.svg'
import scooter from '@material-symbols/svg-600/outlined/moped.svg'
import ship from '@material-symbols/svg-600/outlined/directions_boat.svg'
import tractor from '@material-symbols/svg-600/outlined/agriculture.svg'
import trailer from '@material-symbols/svg-600/outlined/auto_towing.svg'
import train from '@material-symbols/svg-600/outlined/train.svg'
import tram from '@material-symbols/svg-600/outlined/tram.svg'
import truck from '@material-symbols/svg-600/outlined/local_shipping.svg'
import van from '@material-symbols/svg-600/outlined/airport_shuttle.svg'

export const CATEGORIES = {
  default: { label: 'Genérico', icon: fallback },
  animal: { label: 'Animal', icon: animal },
  bicycle: { label: 'Bicicleta', icon: bicycle },
  boat: { label: 'Bote', icon: boat },
  bus: { label: 'Colectivo', icon: bus },
  car: { label: 'Auto', icon: car },
  camper: { label: 'Casa rodante', icon: camper },
  crane: { label: 'Grúa', icon: crane },
  helicopter: { label: 'Helicóptero', icon: helicopter },
  motorcycle: { label: 'Moto', icon: motorcycle },
  person: { label: 'Persona', icon: person },
  plane: { label: 'Avión', icon: plane },
  ship: { label: 'Barco', icon: ship },
  tractor: { label: 'Tractor', icon: tractor },
  trailer: { label: 'Acoplado', icon: trailer },
  train: { label: 'Tren', icon: train },
  tram: { label: 'Tranvía', icon: tram },
  truck: { label: 'Camión', icon: truck },
  van: { label: 'Utilitario', icon: van },
  scooter: { label: 'Scooter', icon: scooter },
} as const satisfies Record<string, { label: string; icon: string }>

export type Category = keyof typeof CATEGORIES

// Categorías que existían en versiones anteriores de Traccar y pueden seguir guardadas en equipos viejos
const LEGACY: Record<string, Category> = { pickup: 'car', offroad: 'car', trolleybus: 'bus' }

/** Normaliza la categoría que viene del servidor; lo desconocido o vacío pasa a "default" */
export const toCategory = (value: string | null | undefined): Category => {
  const v = value?.trim().toLowerCase()
  if (!v) return 'default'
  if (v in CATEGORIES) return v as Category
  return LEGACY[v] ?? 'default'
}

/** Nombre de la imagen de la categoría dentro del mapa */
export const categoryImage = (c: Category) => `category-${c}`
