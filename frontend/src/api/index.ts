import { traccarApi } from './traccar/client'

// Punto único de acceso a datos. Para pasar al BFF propio, se implementa
// PlatformApi en un nuevo adaptador y se cambia esta línea.
export const api = traccarApi

export * from './types'

// Sensores que la plataforma reconoce sin configuración (para el editor de sensores)
export { standardSensorDef } from './traccar/sensors'
