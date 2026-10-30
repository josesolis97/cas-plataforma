import { useQueryClient } from '@tanstack/react-query'
import { LinkIcon, TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { api, ApiError, isUnreachable } from '@/api'
import { MapCanvas } from '@/components/map/MapCanvas'
import { UnitsLayer, type UnitFeature } from '@/components/map/UnitsLayer'
import { LogoMark } from '@/components/Logo'
import { FullScreenSpinner } from '@/components/Spinner'
import { StateBadge } from '@/components/StateBadge'
import { Button } from '@/components/ui/button'
import { trackVisit } from '@/features/audit/track'
import { useServerInfo } from '@/features/auth/hooks'
import { CameraController } from '@/features/live/CameraController'
import { useLiveConnection } from '@/features/live/useLiveConnection'
import { useUnitRows } from '@/features/live/useUnitRows'
import { toCategory } from '@/lib/categories'
import { formatAgo, formatDateTime } from '@/lib/format'
import { STATE_META } from '@/lib/status'
import { SharedUnitDetails } from './SharedUnitDetails'
import { shareCamera, shownUnitId } from './selection'
import { useLive } from '@/stores/live'

type Phase =
  | { name: 'checking' }
  | { name: 'confirm'; userName: string }
  | { name: 'opening' }
  | { name: 'open' }
  | { name: 'invalid' }
  | { name: 'unavailable' }

/** Pantalla pública de un link compartido: mapa de solo lectura con las unidades compartidas */
export function SharePage() {
  const [params] = useSearchParams()
  const token = params.get('token')?.trim() ?? ''
  const qc = useQueryClient()
  const [phase, setPhase] = useState<Phase>(token ? { name: 'checking' } : { name: 'invalid' })

  const open = useCallback(async () => {
    setPhase({ name: 'opening' })
    try {
      // Limpia lo de la sesión anterior del navegador antes de entrar con la del link
      useLive.getState().reset()
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'server' })
      const user = await api.loginWithToken(token)
      qc.setQueryData(['session'], user)
      // El token no debe quedar en la barra de direcciones ni en el historial
      window.history.replaceState(null, '', '/share')
      setPhase({ name: 'open' })
      void trackVisit('open')
    } catch (e) {
      setPhase(isUnreachable(e) || !(e instanceof ApiError) ? { name: 'unavailable' } : { name: 'invalid' })
    }
  }, [qc, token])

  // Si el navegador ya tiene una sesión propia, abrir el link la reemplazaría: se avisa antes
  useEffect(() => {
    if (!token) return
    let cancelled = false
    api
      .getSession()
      .then((user) => {
        if (cancelled) return
        if (user && !user.temporary) setPhase({ name: 'confirm', userName: user.name })
        else void open()
      })
      .catch(() => {
        if (!cancelled) setPhase({ name: 'unavailable' })
      })
    return () => {
      cancelled = true
    }
  }, [token, open])

  switch (phase.name) {
    case 'checking':
    case 'opening':
      return <FullScreenSpinner />
    case 'confirm':
      return (
        <Message
          icon={<TriangleAlert className="text-amber-400" />}
          title="Vas a cerrar tu sesión"
          body={`Este navegador tiene la sesión de ${phase.userName} iniciada. Abrir este link la reemplaza y vas a tener que volver a ingresar con tu contraseña.`}
        >
          <Button onClick={() => void open()}>Abrir de todas formas</Button>
          <a
            href="/"
            className="inline-flex h-9 items-center justify-center rounded-lg border border-line bg-elevated px-4 text-sm font-medium transition-colors hover:border-line-strong hover:bg-hover"
          >
            Volver a mi cuenta
          </a>
        </Message>
      )
    case 'invalid':
      return (
        <Message
          icon={<LinkIcon className="text-muted" />}
          title="Este link ya no está disponible"
          body="Venció o fue revocado por quien lo compartió. Pedile uno nuevo."
        />
      )
    case 'unavailable':
      return (
        <Message
          icon={<TriangleAlert className="text-amber-400" />}
          title="No se pudo abrir el link"
          body="No hay conexión con el servidor. Probá de nuevo en unos minutos."
        >
          <Button onClick={() => window.location.reload()}>Reintentar</Button>
        </Message>
      )
    case 'open':
      return <SharedMap />
  }
}

function Message({
  icon,
  title,
  body,
  children,
}: {
  icon: React.ReactNode
  title: string
  body: string
  children?: React.ReactNode
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 bg-bg p-6 text-center">
      <LogoMark className="size-10" />
      <div className="glass flex max-w-sm flex-col items-center gap-3 rounded-2xl p-6 [&_svg]:size-6">
        {icon}
        <h1 className="text-base font-semibold">{title}</h1>
        <p className="text-sm text-muted">{body}</p>
        {children && <div className="mt-2 flex flex-wrap justify-center gap-2">{children}</div>}
      </div>
    </div>
  )
}

/** Mapa en vivo con las unidades que el link permite ver (Traccar solo le entrega esas al usuario temporal) */
function SharedMap() {
  const server = useServerInfo()
  const initial = useLiveConnection()
  const rows = useUnitRows()
  const socket = useLive((s) => s.socket)
  const [pickedId, setPickedId] = useState<number | null>(null)
  // Una unidad elegida que deja de estar compartida no debe reabrirse sola si vuelve
  if (pickedId !== null && !rows.some((r) => r.unit.id === pickedId)) setPickedId(null)
  const selectedId = shownUnitId(
    rows.map((r) => r.unit.id),
    pickedId,
  )
  const selectedRow = rows.find((r) => r.unit.id === selectedId)
  const single = rows.length === 1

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
  const camera = shareCamera(features, selectedId)

  if (initial.isPending || server.isPending) return <FullScreenSpinner />
  if (initial.isError) {
    const expired = initial.error instanceof ApiError && initial.error.status === 401
    return expired ? (
      <Message
        icon={<LinkIcon className="text-muted" />}
        title="Este link ya no está disponible"
        body="Venció o fue revocado por quien lo compartió. Pedile uno nuevo."
      />
    ) : (
      <Message
        icon={<TriangleAlert className="text-amber-400" />}
        title="No se pudo cargar la ubicación"
        body="Probá de nuevo en unos minutos."
      >
        <Button onClick={() => void initial.refetch()}>Reintentar</Button>
      </Message>
    )
  }

  return (
    <div className="relative flex h-full flex-col bg-bg">
      <header className="relative z-30 flex h-12 shrink-0 items-center gap-2.5 border-b border-line bg-surface-solid/95 px-3 backdrop-blur">
        <LogoMark className="size-6" />
        <span className="text-sm font-semibold">Ubicación compartida</span>
        <span className="ml-auto text-[11px] text-muted">{socket === 'open' ? 'En vivo' : 'Reconectando…'}</span>
      </header>
      <div className="relative min-h-0 flex-1">
        <MapCanvas className="absolute inset-0" center={server.data?.center ?? { lat: -34.6, lng: -58.4 }} zoom={server.data?.zoom ?? 12}>
          <UnitsLayer units={features} selectedId={selectedId} onSelect={setPickedId} />
          <CameraController features={features} selected={camera.selected} hasPanel={selectedRow !== undefined} follow={camera.follow} />
        </MapCanvas>
        {selectedRow ? (
          <div
            data-testid="share-panel"
            className="absolute z-20 flex flex-col max-md:inset-x-2 max-md:bottom-2 max-md:max-h-[62%] md:bottom-3 md:right-3 md:top-3 md:w-[400px]"
          >
            <SharedUnitDetails
              unit={selectedRow.unit}
              position={selectedRow.position}
              state={selectedRow.state}
              onClose={single ? undefined : () => setPickedId(null)}
            />
          </div>
        ) : (
          <ul className="glass absolute inset-x-2 bottom-2 z-20 max-h-[40%] space-y-2 overflow-y-auto rounded-2xl p-3 md:inset-x-auto md:right-3 md:top-3 md:bottom-auto md:w-80">
            {rows.length === 0 && <li className="text-sm text-muted">No hay unidades para mostrar.</li>}
            {rows.map(({ unit, position, state }) => (
              <li key={unit.id}>
                <button
                  type="button"
                  onClick={() => setPickedId(unit.id)}
                  className="flex w-full items-center gap-3 text-left"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{unit.name}</div>
                    <div
                      className="data text-[11px] text-faint"
                      title={formatDateTime(position?.time ?? unit.lastUpdate)}
                    >
                      {position ? `Actualizado ${formatAgo(position.time)}` : 'Sin posición todavía'}
                    </div>
                  </div>
                  <StateBadge state={state} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
