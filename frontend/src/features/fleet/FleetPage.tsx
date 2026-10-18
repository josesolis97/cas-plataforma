import { useSearchParams } from 'react-router'
import { DriversTab } from '@/features/drivers/DriversTab'
import { GroupsTab } from '@/features/groups/GroupsTab'
import { cn } from '@/lib/utils'

const TABS = [
  { id: 'grupos', label: 'Grupos' },
  { id: 'conductores', label: 'Conductores' },
] as const

type Tab = (typeof TABS)[number]['id']

/** "Flota": administración de grupos y conductores. Las pestañas se enlazan con ?tab=grupos|conductores */
export function FleetPage() {
  const [params, setParams] = useSearchParams()
  const tab: Tab = params.get('tab') === 'conductores' ? 'conductores' : 'grupos'

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <div>
          <h1 className="text-lg font-semibold">Flota</h1>
          <p className="text-xs text-muted">Organizá tus unidades en grupos y asignales conductores.</p>
        </div>

        <nav aria-label="Secciones de flota" className="glass flex w-fit gap-1 rounded-xl p-1">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => setParams({ tab: t.id }, { replace: true })}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                tab === t.id ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
              )}
            >
              {t.label}
            </button>
          ))}
        </nav>

        {tab === 'grupos' ? <GroupsTab /> : <DriversTab />}
      </div>
    </div>
  )
}
