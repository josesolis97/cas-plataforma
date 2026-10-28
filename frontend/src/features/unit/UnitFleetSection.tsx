import { Link } from 'react-router'
import type { Unit } from '@/api'
import { Collapsible } from '@/components/Collapsible'
import { useSession } from '@/features/auth/hooks'
import { DocumentsSection } from '@/features/documents/DocumentsSection'
import { useDrivers, useUnitDriverIds } from '@/features/drivers/hooks'
import { useGroupNames, useGroups } from '@/features/live/useCatalog'
import { UnitAlertsSection } from '@/features/notifications/UnitAlertsSection'
import { SENSOR_TITLE, UnitSensorSection } from '@/features/waits/UnitSensorSection'
import { fleetLine } from './fleetLine'

/** Valor de la línea: "…" cargando, "—" si falló (con title), texto normal si hay dato */
function Value({ text, failed }: { text: string | null; failed: boolean }) {
  if (failed) return <span title="No se pudo cargar">—</span>
  return <span title={text ?? undefined}>{text ?? '…'}</span>
}

/** Grupo y conductor en una línea de solo lectura; se editan en Flota */
function FleetLine({ unit }: { unit: Unit }) {
  const writer = !(useSession().data?.readonly ?? true)
  const groups = useGroups()
  const names = useGroupNames(groups.data)
  const drivers = useDrivers()
  const linked = useUnitDriverIds(unit.id)
  const line = fleetLine({ groupId: unit.groupId, names: groups.data ? names : undefined, linkedIds: linked.data, visibleDrivers: drivers.data })

  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
      <span className="min-w-0 truncate">
        <span className="text-muted">Grupo: </span>
        <Value text={line.group} failed={groups.isError} />
      </span>
      <span aria-hidden className="text-muted">
        ·
      </span>
      <span className="min-w-0 truncate">
        <span className="text-muted">Conductor: </span>
        <Value text={line.driver} failed={drivers.isError || linked.isError} />
      </span>
      {writer && (
        <Link to="/fleet" className="text-xs text-muted hover:text-brand hover:underline">
          Editar en Flota
        </Link>
      )}
    </p>
  )
}

/** Fleet admin sections of the vehicle panel; every section is lazy and lives in its own file */
export function UnitFleetSection({ unit }: { unit: Unit }) {
  const admin = useSession().data?.admin ?? false
  return (
    <section className="space-y-2">
      <FleetLine unit={unit} />
      <Collapsible title="Alertas">{() => <UnitAlertsSection unit={unit} />}</Collapsible>
      <Collapsible title="Documentos">{() => <DocumentsSection key={unit.id} unit={unit} />}</Collapsible>
      {admin && <Collapsible title={SENSOR_TITLE}>{() => <UnitSensorSection key={unit.id} unit={unit} />}</Collapsible>}
    </section>
  )
}
