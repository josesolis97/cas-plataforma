import { Hexagon, List, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useNavigate, useParams } from 'react-router'
import type { Geofence } from '@/api'
import { GEOFENCE_DEFAULT_COLOR } from '@/components/map/geofences'
import { GeofencesLayer } from '@/components/map/GeofencesLayer'
import { MapCanvas } from '@/components/map/MapCanvas'
import { UnitsLayer, type UnitFeature } from '@/components/map/UnitsLayer'
import { FullScreenSpinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useServerInfo, useSession } from '@/features/auth/hooks'
import { draftFrom, newDraft, type GeofenceDraft } from '@/features/geofences/draft'
import { GeofenceAssign } from '@/features/geofences/GeofenceAssign'
import { GeofenceEditor } from '@/features/geofences/GeofenceEditor'
import { GeofenceList } from '@/features/geofences/GeofenceList'
import { UnitPanel } from '@/features/unit/UnitPanel'
import { toCategory } from '@/lib/categories'
import { deviceType } from '@/lib/devices'
import { STATE_META } from '@/lib/status'
import { usePersistentState } from '@/lib/usePersistentState'
import { cn } from '@/lib/utils'
import { CameraController } from './CameraController'
import { LG, listDocked, MD, shouldCloseDrawer, shouldFocusPanel } from './layout'
import { useGeofences, useGroupNames, useGroups } from './useCatalog'
import { UnitList, type GroupFilter } from './UnitList'
import { useUnitRows, type UnitRow } from './useUnitRows'
import { matchesFilter, useValueFilter } from './valueFilter'

type Tab = 'units' | 'geofences'

// Usa Marker de maplibre-gl: se carga junto al mapa, nunca con el resto de la app
const GeofenceDrawLayer = lazy(() =>
  import('@/components/map/GeofenceDrawLayer').then((m) => ({ default: m.GeofenceDrawLayer })),
)

const typeOf = (r: UnitRow) => deviceType(r.position?.protocol)
const modelOf = (r: UnitRow) => r.unit.model
const ignore = () => {}

/** Avisa al cruzar los cortes md y lg (media queries, no cada resize) */
function subscribeBreakpoints(onChange: () => void) {
  const queries = [MD, LG].map((w) => window.matchMedia(`(min-width: ${w}px)`))
  for (const q of queries) q.addEventListener('change', onChange)
  return () => {
    for (const q of queries) q.removeEventListener('change', onChange)
  }
}

export function LivePage() {
  const server = useServerInfo()
  const readonly = useSession().data?.readonly ?? true
  const allRows = useUnitRows()
  const groups = useGroups()
  const geofences = useGeofences()
  const groupNames = useGroupNames(groups.data)
  const navigate = useNavigate()
  const params = useParams()
  const selectedId = params.unitId ? Number(params.unitId) : null

  const [listOpen, setListOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  // El cajón se cierra al cambiar de unidad (incluido Atrás/Adelante); se ajusta durante el render
  const [lastSelectedId, setLastSelectedId] = useState(selectedId)
  if (lastSelectedId !== selectedId) {
    setLastSelectedId(selectedId)
    setListOpen(false)
  }
  const [follow, setFollow] = useState(false)
  const [tab, setTab] = useState<Tab>('units')
  const [groupFilter, setGroupFilter] = usePersistentState<GroupFilter>('live.groupFilter', 'all')
  const [grouped, setGrouped] = usePersistentState('live.grouped', false)
  const [showGeofences, setShowGeofences] = usePersistentState('live.showGeofences', true)
  const [geofenceFocus, setGeofenceFocus] = useState<{ geofence: Geofence; nonce: number } | null>(null)
  /** Geocerca en edición: mientras tanto, los clics en el mapa dibujan */
  const [draft, setDraft] = useState<GeofenceDraft | null>(null)
  const [assigning, setAssigning] = useState<Geofence | null>(null)
  const geofenceBusy = draft !== null || assigning !== null

  // Si el grupo guardado ya no existe (o el usuario perdió acceso), volver a "todos"
  const effectiveGroup: GroupFilter =
    typeof groupFilter === 'number' && groups.data && !groups.data.some((g) => g.id === groupFilter)
      ? 'all'
      : groupFilter

  const typeFilter = useValueFilter('live.typeFilter', allRows, typeOf)
  const modelFilter = useValueFilter('live.modelFilter', allRows, modelOf)

  // Los filtros de grupo, tipo y modelo aplican a la lista y al mapa
  const rows = useMemo(
    () =>
      allRows.filter(
        (r) =>
          (effectiveGroup === 'all' ||
            (effectiveGroup === 'none' ? !r.unit.groupId : r.unit.groupId === effectiveGroup)) &&
          matchesFilter(typeFilter.value, typeOf(r)) &&
          matchesFilter(modelFilter.value, modelOf(r)),
      ),
    [allRows, effectiveGroup, typeFilter.value, modelFilter.value],
  )

  const features = useMemo<UnitFeature[]>(
    () =>
      rows.flatMap(({ unit, position, state }) =>
        position
          ? [
              {
                id: unit.id,
                name: unit.name,
                lat: position.lat,
                lng: position.lng,
                course: position.course,
                color: STATE_META[state].color,
                moving: state === 'moving',
                category: toCategory(unit.category),
              },
            ]
          : [],
      ),
    [rows],
  )

  // La unidad seleccionada se muestra aunque no pertenezca al grupo filtrado
  const selectedRow = allRows.find((r) => r.unit.id === selectedId)
  const selectedFeature = features.find((f) => f.id === selectedId) ?? null
  // En tablet (md-lg) la lista cede el lugar al panel de la unidad y pasa a ser un cajón, como en móvil
  // (ver listDocked en ./layout: las clases de abajo deben seguir los mismos cortes)
  const listCompact = selectedRow !== undefined
  // Con la lista fija no hay cajón: sin cajón no hay nada que abrir, cerrar ni ocultar al teclado.
  // Solo se guarda el booleano: se vuelve a renderizar al cruzar un corte, no en cada resize.
  const docked = useSyncExternalStore(subscribeBreakpoints, () => listDocked(window.innerWidth, listCompact))
  const drawerClosed = !docked && !listOpen

  // Al pasar a la lista fija el cajón queda cerrado, para no reaparecer abierto al volver a achicar
  const compactRef = useRef(listCompact)
  useEffect(() => {
    compactRef.current = listCompact
  })
  useEffect(
    () =>
      subscribeBreakpoints(() => {
        if (listDocked(window.innerWidth, compactRef.current)) setListOpen(false)
      }),
    [],
  )

  // En window (burbuja): corre después de los menús y diálogos, que están en document y consumen el Esc
  useEffect(() => {
    if (!listOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (!shouldCloseDrawer(e, !!document.querySelector('[role="dialog"],[data-floating-panel]'))) return
      setListOpen(false)
      toggleRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [listOpen])

  // Al elegir una unidad en la lista (o el cajón) el foco pasa al panel, no queda en <body>
  const panelRef = useRef<HTMLDivElement>(null)
  /** Unidad elegida en la lista cuyo panel debe recibir el foco al abrirse */
  const focusPanel = useRef<number | null>(null)
  const panelUnitId = selectedRow?.unit.id
  useEffect(() => {
    if (shouldFocusPanel(focusPanel.current, panelUnitId)) {
      focusPanel.current = null
      panelRef.current?.querySelector<HTMLElement>('[title="Cerrar"]')?.focus()
    } else if (focusPanel.current !== selectedId) {
      // La selección pasó a otra unidad (mapa, URL, Atrás): el pedido ya no vale
      focusPanel.current = null
    }
  }, [panelUnitId, selectedId])

  const select = useCallback(
    (id: number) => {
      setListOpen(false)
      setFollow(false)
      navigate(`/units/${id}`)
    },
    [navigate],
  )

  const selectFromList = (id: number) => {
    if (id === selectedId) panelRef.current?.querySelector<HTMLElement>('[title="Cerrar"]')?.focus()
    else focusPanel.current = id
    select(id)
  }

  const focusGeofence = (geofence: Geofence) => {
    setListOpen(false)
    setShowGeofences(true)
    setGeofenceFocus({ geofence, nonce: Date.now() })
    if (selectedId) navigate('/')
  }

  const editGeofence = (geofence: Geofence) => {
    setDraft(draftFrom(geofence))
    setShowGeofences(true)
    setGeofenceFocus({ geofence, nonce: Date.now() })
  }

  if (server.isPending) return <FullScreenSpinner />
  const center = server.data?.center ?? { lat: -34.6, lng: -58.4 }

  return (
    <div className="relative h-full overflow-hidden">
      <MapCanvas
        className="absolute inset-0"
        center={center}
        zoom={server.data?.zoom ?? 12}
        controlsClassName={listCompact ? 'lg:left-[364px]' : 'md:left-[364px]'}
        controls={
          <button
            onClick={() => setShowGeofences(!showGeofences)}
            title={showGeofences ? 'Ocultar geocercas' : 'Mostrar geocercas'}
            className={cn(
              'glass flex h-[38px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium transition-all',
              showGeofences
                ? '!border-violet-500/50 text-violet-300 shadow-[0_0_20px_-6px_#8b5cf6]'
                : 'text-muted hover:text-fg',
            )}
          >
            <Hexagon className="size-4" />
            <span className="max-sm:hidden">Geocercas</span>
          </button>
        }
      >
        {/* Las geocercas van primero para quedar debajo de las unidades */}
        <GeofencesLayer
          geofences={geofences.data ?? []}
          visible={showGeofences}
          focus={geofenceFocus}
          hiddenId={draft?.id}
        />
        <UnitsLayer units={features} selectedId={selectedId} onSelect={draft ? ignore : select} />
        <CameraController features={features} selected={selectedFeature} hasPanel={listCompact} follow={follow} />
        {draft && (
          <Suspense fallback={null}>
            <GeofenceDrawLayer
              area={draft.area}
              shape={draft.shape}
              color={draft.color ?? GEOFENCE_DEFAULT_COLOR}
              onChange={(area) => setDraft((d) => d && { ...d, area })}
            />
          </Suspense>
        )}
      </MapCanvas>

      {/* Panel lateral flotante; en móvil (y en tablet con una unidad abierta) es un cajón deslizable */}
      <aside
        id="live-list"
        data-testid="live-list"
        inert={drawerClosed}
        className={cn(
          'glass absolute z-20 flex flex-col overflow-hidden rounded-2xl transition-transform',
          'bottom-3 left-3 top-3 w-[340px]',
          listCompact
            ? 'max-lg:bottom-2 max-lg:left-2 max-lg:top-2 md:max-lg:z-30 max-lg:w-[min(22rem,88vw)]'
            : 'max-md:bottom-2 max-md:left-2 max-md:top-2 max-md:w-[min(22rem,88vw)]',
          !listOpen &&
            (listCompact ? 'max-lg:-translate-x-[calc(100%+1rem)]' : 'max-md:-translate-x-[calc(100%+1rem)]'),
        )}
      >
        <div className="flex gap-5 border-b border-line px-4 pt-3">
          <TabButton active={tab === 'units'} onClick={() => setTab('units')} disabled={geofenceBusy}>
            Unidades
            <span className="data text-[11px] opacity-70">{rows.length}</span>
          </TabButton>
          <TabButton active={tab === 'geofences'} onClick={() => setTab('geofences')}>
            Geocercas
            {geofences.data && <span className="data text-[11px] opacity-70">{geofences.data.length}</span>}
          </TabButton>
        </div>
        <div className="min-h-0 flex-1">
          {tab === 'units' ? (
            <UnitList
              rows={rows}
              selectedId={selectedId}
              onSelect={selectFromList}
              groupNames={groupNames}
              groupFilter={effectiveGroup}
              onGroupFilter={setGroupFilter}
              typeFilter={typeFilter}
              modelFilter={modelFilter}
              grouped={grouped}
              onGrouped={setGrouped}
            />
          ) : draft ? (
            <GeofenceEditor
              key={draft.id ?? 'new'}
              draft={draft}
              onChange={setDraft}
              onClose={() => setDraft(null)}
              onSaved={(g) => {
                setDraft(null)
                focusGeofence(g)
              }}
            />
          ) : assigning ? (
            <GeofenceAssign geofence={assigning} onClose={() => setAssigning(null)} />
          ) : (
            <GeofenceList
              geofences={geofences.data}
              loading={geofences.isPending}
              error={geofences.isError}
              onSelect={focusGeofence}
              readonly={readonly}
              onCreate={() => {
                setDraft(newDraft())
                setShowGeofences(true)
              }}
              onEdit={editGeofence}
              onAssign={setAssigning}
            />
          )}
        </div>
      </aside>
      {listOpen && (
        <div
          className={cn('absolute inset-0 z-10 bg-black/40', listCompact ? 'md:max-lg:z-[25] lg:hidden' : 'md:hidden')}
          onClick={() => setListOpen(false)}
        />
      )}

      <Button
        ref={toggleRef}
        aria-expanded={listOpen}
        aria-controls="live-list"
        variant="outline"
        className={cn('glass absolute left-3 top-3 z-10 md:max-lg:h-10', listCompact ? 'lg:hidden' : 'md:hidden')}
        onClick={() => setListOpen((o) => !o)}
      >
        {listOpen ? <X /> : <List />}
        {tab === 'units' ? 'Unidades' : 'Geocercas'}
      </Button>

      {selectedRow && (
        <div
          ref={panelRef}
          data-testid="live-panel"
          className="absolute z-20 flex flex-col max-md:inset-x-2 max-md:bottom-2 max-md:max-h-[62%] md:bottom-3 md:right-3 md:top-3 md:w-[400px]"
        >
          <UnitPanel
            unit={selectedRow.unit}
            position={selectedRow.position}
            state={selectedRow.state}
            follow={follow}
            onToggleFollow={() => setFollow((f) => !f)}
            onClose={() => navigate('/')}
          />
        </div>
      )}
    </div>
  )
}

function TabButton({
  active,
  onClick,
  disabled,
  children,
}: {
  active: boolean
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'relative flex items-center gap-1.5 pb-2.5 text-sm font-medium transition-colors disabled:opacity-40',
        active ? 'text-fg' : 'text-muted hover:text-fg',
      )}
    >
      {children}
      {active && (
        <span className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-brand shadow-[0_0_8px_var(--color-brand)]" />
      )}
    </button>
  )
}
