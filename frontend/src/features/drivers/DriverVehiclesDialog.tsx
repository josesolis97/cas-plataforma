import { useMemo } from 'react'
import { api, type Driver } from '@/api'
import { AssignVehiclesDialog } from '@/features/fleet/AssignVehiclesDialog'
import { HIDDEN_DRIVER as HIDDEN, planDriverAssignment } from '@/features/fleet/assignRules'
import { Button } from '@/components/ui/button'
import { useLive } from '@/stores/live'
import { driverSelection } from './driverRules'
import { useDrivers } from './hooks'
import { useUnitDrivers } from './useUnitDrivers'

/** Asigna vehículos a un conductor: tildar reemplaza al conductor previo del vehículo, destildar lo desvincula */
export function DriverVehiclesDialog({ driver, onClose }: { driver: Driver; onClose: () => void }) {
  const unitsById = useLive((s) => s.units)
  const units = useMemo(() => Object.values(unitsById).sort((a, b) => a.name.localeCompare(b.name, 'es')), [unitsById])
  const driversData = useDrivers().data
  const drivers = useMemo(() => driversData ?? [], [driversData])
  const nameOf = (id: number) => (id === HIDDEN ? 'otro conductor' : (drivers.find((d) => d.id === id)?.name ?? 'otro conductor'))
  const { linked, reload, retryFailed } = useUnitDrivers(useMemo(() => units.map((u) => u.id), [units]))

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

  const unreadable = [...linked.values()].filter((l) => l.status === 'error').length

  return (
    <AssignVehiclesDialog
      title={`Vehículos de ${driver.name}`}
      units={units}
      initial={initial}
      hint={(u) => {
        if (linked.get(u.id)?.status === 'error') return 'no se pudo leer el conductor'
        const d = current.get(u.id)
        if (d === HIDDEN) return 'Tiene un conductor de otro usuario'
        return d === undefined ? 'cargando…' : d === null ? 'sin conductor' : `con ${nameOf(d)}`
      }}
      warning={(u) => {
        const d = current.get(u.id)
        return d === undefined || d === null || d === driver.id ? null : `reemplaza a ${nameOf(d)}`
      }}
      // Sin lectura OK o con conductores ocultos: no se puede escribir sin riesgo de dejarlo con dos
      locked={(u) => !current.has(u.id) || current.get(u.id) === HIDDEN}
      notice={
        unreadable > 0 && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-400">
            <p>No se pudo leer {unreadable === 1 ? '1 vehículo' : `${unreadable} vehículos`}.</p>
            <Button type="button" variant="ghost" size="sm" onClick={() => void retryFailed()}>
              Reintentar lectura
            </Button>
          </div>
        )
      }
      plan={(selected) => {
        const { link, unlink } = planDriverAssignment(current, driver.id, selected)
        return [
          ...link.map((l) => ({ unitId: l.unitId, run: () => api.setUnitDriver(l.unitId, driver.id) })),
          // Solo este conductor: no se tocan otros vínculos del vehículo
          ...unlink.map((unitId) => ({ unitId, run: () => api.unlinkUnitDriver(unitId, driver.id) })),
        ]
      }}
      onSettled={(ids) => void reload(ids)}
      onClose={onClose}
    />
  )
}

