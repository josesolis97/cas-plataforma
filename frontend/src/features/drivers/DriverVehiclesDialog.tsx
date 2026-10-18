import { useMemo } from 'react'
import { api, type Driver } from '@/api'
import { AssignVehiclesDialog } from '@/features/fleet/AssignVehiclesDialog'
import { planDriverAssignment } from '@/features/fleet/assignRules'
import { useLive } from '@/stores/live'
import { driverSelection } from './driverRules'
import { useDrivers } from './hooks'
import { useUnitDrivers } from './useUnitDrivers'

/** Marca de "tiene un conductor que este usuario no ve" dentro del mapa de conductores actuales */
const HIDDEN = -1

/** Asigna vehículos a un conductor: tildar reemplaza al conductor previo del vehículo, destildar lo desvincula */
export function DriverVehiclesDialog({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  const unitsById = useLive((s) => s.units)
  const units = useMemo(() => Object.values(unitsById).sort((a, b) => a.name.localeCompare(b.name, 'es')), [unitsById])
  const driversData = useDrivers().data
  const drivers = useMemo(() => driversData ?? [], [driversData])
  const nameOf = (id: number) => (id === HIDDEN ? 'otro conductor' : (drivers.find((d) => d.id === id)?.name ?? 'otro conductor'))
  const { linked, reload } = useUnitDrivers(useMemo(() => units.map((u) => u.id), [units]))

  // Conductor actual de cada vehículo ya leído; los que fallaron o faltan quedan fuera del diff
  const current = useMemo(() => {
    const visible = drivers.map((d) => d.id)
    const m = new Map<number, number | null>()
    for (const [id, l] of linked) {
      if (l.status !== 'ok') continue
      const sel = driverSelection(l.ids, visible)
      m.set(id, sel.kind === 'none' ? null : sel.kind === 'visible' ? sel.id : HIDDEN)
    }
    return m
  }, [linked, drivers])
  const initial = useMemo(() => new Set([...current].filter(([, d]) => d === driver.id).map(([id]) => id)), [current, driver.id])

  return (
    <AssignVehiclesDialog
      title={`Vehículos de ${driver.name}`}
      units={units}
      initial={initial}
      hint={(u) => {
        if (linked.get(u.id)?.status === 'error') return 'no se pudo leer el conductor'
        const d = current.get(u.id)
        return d === undefined ? 'cargando…' : d === null ? 'sin conductor' : `con ${nameOf(d)}`
      }}
      warning={(u) => {
        const d = current.get(u.id)
        return d === undefined || d === null || d === driver.id ? null : `reemplaza a ${nameOf(d)}`
      }}
      locked={(u) => !current.has(u.id)}
      plan={(selected) => {
        const { link, unlink } = planDriverAssignment(current, driver.id, selected)
        const set = (unitId: number, driverId: number | null) => ({ unitId, run: () => api.setUnitDriver(unitId, driverId) })
        return [...link.map((l) => set(l.unitId, driver.id)), ...unlink.map((id) => set(id, null))]
      }}
      onSettled={(ids) => void reload(ids)}
      onClose={onClose}
    />
  )
}

