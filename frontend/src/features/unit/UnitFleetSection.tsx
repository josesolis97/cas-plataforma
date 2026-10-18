import type { Unit } from '@/api'
import { Collapsible } from '@/components/Collapsible'
import { UnitDriverSelect } from '@/features/drivers/UnitDriverSelect'
import { UnitAlertsSection } from '@/features/notifications/UnitAlertsSection'
import { UnitGroupSelect } from '@/features/groups/UnitGroupSelect'

/** Fleet admin sections of the vehicle panel; every section is lazy and lives in its own file */
export function UnitFleetSection({ unit }: { unit: Unit }) {
  return (
    <section className="space-y-2">
      <Collapsible title="Grupo">{() => <UnitGroupSelect unit={unit} />}</Collapsible>
      <Collapsible title="Conductor">{() => <UnitDriverSelect unit={unit} />}</Collapsible>
      <Collapsible title="Alertas">{() => <UnitAlertsSection unit={unit} />}</Collapsible>
    </section>
  )
}
