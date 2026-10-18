import { ClipboardList, History, Link2, MoreHorizontal, Radio, ShieldCheck, Users, WifiOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router'
import { isUnreachable } from '@/api'
import { LogoMark } from '@/components/Logo'
import { Popover } from '@/components/Popover'
import { ServerDown } from '@/components/ServerDown'
import { FullScreenSpinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { trackVisit } from '@/features/audit/track'
import { RETRY_UNREACHABLE_MS, useSession } from '@/features/auth/hooks'
import { useLiveConnection, useNow } from '@/features/live/useLiveConnection'
import { NotificationsMenu } from '@/features/notifications/NotificationsMenu'
import { useAlertSound } from '@/features/notifications/alertSound'
import { usePushRefresh } from '@/features/notifications/hooks'
import { dayjs } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useLive } from '@/stores/live'
import { EventToasts } from './EventToasts'
import { InstallButton } from './InstallButton'
import { isGroupActive, isNavActive, navLayout } from './navLayout'
import { UserMenu } from './UserMenu'

const SOCKET_META = {
  open: { label: 'En vivo', color: '#22c55e' },
  connecting: { label: 'Conectando', color: '#f59e0b' },
  closed: { label: 'Sin conexión', color: '#ef4444' },
} as const

const NAV_ITEMS = [
  { to: '/', icon: <Radio />, label: 'En vivo' },
  { to: '/history', icon: <History />, label: 'Historial' },
  { to: '/reports', icon: <ClipboardList />, label: 'Reportes' },
  { to: '/fleet', icon: <Users />, label: 'Flota' },
  {
    to: '/shared',
    icon: <Link2 />,
    label: 'Compartidos',
    group: 'more' as const,
  },
  {
    to: '/audit',
    icon: <ShieldCheck />,
    label: 'Auditoría',
    group: 'more' as const,
    adminOnly: true,
  },
]

export function AppShell() {
  const user = useSession().data
  const initial = useLiveConnection()
  usePushRefresh()
  const { inline, more } = navLayout(NAV_ITEMS, !!user?.admin)
  useAlertSound()

  // Sesión que ya estaba iniciada al abrir la app (el ingreso con contraseña lo registra useLogin)
  const userId = user?.id
  useEffect(() => {
    if (userId !== undefined) void trackVisit('open')
  }, [userId])

  return (
    <div className="flex h-full flex-col bg-bg">
      <header className="relative z-30 flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface-solid/95 px-3 backdrop-blur sm:gap-5 sm:px-4">
        <div className="flex items-center gap-2.5">
          <LogoMark className="size-7" />
          <span className="hidden items-baseline gap-2 lg:flex">
            <span className="text-[19px] font-bold leading-none tracking-[-0.04em]">cas</span>
            <span className="border-l border-line-strong pl-2 text-[13px] font-medium leading-none text-muted">
              Plataforma GPS
            </span>
          </span>
        </div>

        <nav className="flex shrink-0 items-center gap-1 rounded-xl border border-line bg-elevated p-1">
          {inline.map((i) => (
            <NavItem key={i.to} to={i.to} icon={i.icon} label={i.label} />
          ))}
          {more.length > 0 && <MoreMenu items={more} />}
        </nav>

        <div className="ml-auto flex items-center gap-2 sm:gap-4">
          <InstallButton />
          <NotificationsMenu />
          <SocketStatus />
          <Clock />
          <UserMenu />
        </div>
      </header>

      <main className="relative min-h-0 flex-1">
        {initial.isPending ? (
          <FullScreenSpinner />
        ) : isUnreachable(initial.error) ? (
          <ServerDown
            error={initial.error}
            onRetry={() => initial.refetch()}
            retrying={initial.isFetching}
            autoRetrySeconds={RETRY_UNREACHABLE_MS / 1000}
          />
        ) : initial.isError ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-muted">
            No se pudieron cargar las unidades.
            <Button variant="outline" onClick={() => initial.refetch()}>
              Reintentar
            </Button>
          </div>
        ) : (
          <Outlet />
        )}
        <EventToasts />
        {initial.isSuccess && <ConnectionLost />}
      </main>
    </div>
  )
}

const NAV_BASE =
  'flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-sm font-medium leading-none transition-all [&_svg]:size-4 [&_svg]:shrink-0'
const navState = (active: boolean) =>
  active
    ? 'bg-brand/15 text-brand shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-brand)_35%,transparent)]'
    : 'text-muted hover:text-fg'

/** Secciones secundarias agrupadas; el disparador se marca activo si la ruta es una de ellas */
function MoreMenu({ items }: { items: typeof NAV_ITEMS }) {
  const [open, setOpen] = useState(false)
  const active = isGroupActive(
    useLocation().pathname,
    items.map((i) => i.to),
  )
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      className="sm:right-auto sm:left-0 sm:w-48"
      trigger={(props) => (
        <button
          {...props}
          type="button"
          title="Más secciones"
          aria-label="Más secciones"
          className={cn(NAV_BASE, navState(active))}
        >
          <MoreHorizontal />
          <span className="max-sm:hidden">Más</span>
        </button>
      )}
    >
      <div className="flex flex-col gap-1 p-1.5">
        {items.map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            onClick={() => setOpen(false)}
            className={({ isActive }) => cn(NAV_BASE, 'justify-start', navState(isActive))}
          >
            {i.icon}
            {i.label}
          </NavLink>
        ))}
      </div>
    </Popover>
  )
}

function NavItem({ to, icon, label }: { to: string; icon: React.ReactNode; label: string }) {
  // La regla de activo es propia (isNavActive): NavLink no sabe que /units/:id también es "En vivo"
  const active = isNavActive(to, useLocation().pathname)
  return (
    <NavLink
      to={to}
      // En pantallas chicas solo queda el ícono: el nombre accesible sale de acá
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      className={cn(NAV_BASE, navState(active))}
    >
      {icon}
      <span className="max-sm:hidden">{label}</span>
    </NavLink>
  )
}

function SocketStatus() {
  const socket = useLive((s) => s.socket)
  const meta = SOCKET_META[socket]
  return (
    <span
      className="flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] font-medium"
      style={{
        color: meta.color,
        borderColor: `color-mix(in srgb, ${meta.color} 30%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${meta.color} 10%, transparent)`,
      }}
      title={meta.label}
    >
      <span className="relative flex size-1.5">
        {socket !== 'closed' && (
          <span className="absolute inset-0 animate-ping rounded-full" style={{ backgroundColor: meta.color }} />
        )}
        <span className="size-1.5 rounded-full" style={{ backgroundColor: meta.color }} />
      </span>
      <span className="max-md:hidden">{meta.label}</span>
    </span>
  )
}

/** Cortes breves (reconexión del socket) no se avisan */
const CONNECTION_LOST_DELAY_MS = 5000

/** Aviso sobre el mapa mientras no hay conexión en tiempo real; el socket se reconecta solo */
function ConnectionLost() {
  const since = useLive((s) => s.socketDownSince)
  const now = useNow(1000)
  const visible = since !== null && now - since >= CONNECTION_LOST_DELAY_MS

  if (!visible) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 z-30 flex justify-center px-3">
      <div className="glass flex max-w-md animate-fade-in items-center gap-3 rounded-xl border-red-500/40 px-4 py-2.5 shadow-[0_0_32px_-10px_#ef4444]">
        <WifiOff className="size-4 shrink-0 text-red-400" />
        <div className="text-xs leading-snug">
          <p className="font-semibold">Sin conexión con el servidor desde las {dayjs(since).format('HH:mm')}</p>
          <p className="text-muted">El mapa puede estar desactualizado. Reintentando…</p>
        </div>
      </div>
    </div>
  )
}

function Clock() {
  const [now, setNow] = useState(() => dayjs())
  useEffect(() => {
    const t = setInterval(() => setNow(dayjs()), 1000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="hidden text-right leading-none md:block">
      <div className="data text-sm font-medium">{now.format('HH:mm:ss')}</div>
      <div className="eyebrow mt-1 !text-[9px]">{now.format('ddd D MMM')}</div>
    </div>
  )
}
