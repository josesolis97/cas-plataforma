import type { TraccarDevice } from './mappers'

/** El PUT de Traccar reemplaza el equipo completo: se parte del actual y solo cambia el grupo (null = sin grupo, 0) */
export const mergeDevice = (current: TraccarDevice, { groupId }: { groupId: number | null }): TraccarDevice => ({
  ...current,
  groupId: groupId ?? 0,
})
