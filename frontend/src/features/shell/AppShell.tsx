import { ClipboardList, FileClock, History, Hourglass, Link2, MoreHorizontal, Radio, Route, ShieldCheck, Users, WifiOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { isUnreachable } from '@/api'
import { LogoMark } from '@/components/Logo'
import { Popover } from '@/components/Popover'
import { ServerDown } from '@/components/ServerDown'
import { FullScreenSpinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { trackVisit } from '@/features/audit/track'
import { RETRY_UNREACHABLE_MS, useSession } from '@/features/auth/hooks'
import { ExpiryIndicator } from '@/features/documents/ExpiryIndicator'
import { WaitIndicator } from '@/features/waits/WaitIndicator'
import { useLiveConnection, useNow } from '@/features/live/useLiveConnection'
import { NotificationsMenu } from '@/features/notifications/NotificationsMenu'
import { useAlertSound } from '@/features/notifications/alertSound'
import { usePushRefresh } from '@/features/notifications/hooks'
import { dayjs } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useLive } from '@/stores/live'
import { EventToasts } from './EventToasts'
import { InstallButton } from './InstallButton'
import { NAV_ITEMS, PHONE_INLINE, type NavPath } from './navItems'
import { isGroupActive, isNavActive, navLayout, splitForPhone } from './navLayout'
import { UserMenu } from './UserMenu'

const SOCKET_META = {
  open: { label: 'En vivo', color: '#22c55e' },
  connecting: { label: 'Conectando', color: '#f59e0b' },
  closed: { label: 'Sin conexión', color: '#ef4444' },
} as const

const NAV_ICONS: Record<NavPath, React.ReactNode> = {
  '/': <Radio />,
  '/history': <History />,
  '/reports': <ClipboardList />,
  '/fleet': <Users />,
  '/trips': <Route />,
  '/shared': <Link2 />,
  '/expiries': <FileClock />,
  '/esperando': <Hourglass />,
  '/audit': <ShieldCheck />,
}
const NAV = NAV_ITEMS.map((i) => ({ ...i, icon: NAV_ICONS[i.to] }))

export function AppShell() {
  const user = useSession().data
  const initial = useLiveConnection()
  usePushRefresh()
  const { inline, more } = navLayout(NAV, { isAdmin: !!user?.admin, casTrips: !!user?.casTrips })
  const { pinned, spill } = splitForPhone(inline, PHONE_INLINE)
  useAlertSound()

  // Sesión que ya estaba iniciada al abrir la app (el ingreso con contraseña lo registra useLogin)
  const userId = user?.id
  useEffect(() => {
    if (userId !== undefined) void trackVisit('open')
  }, [userId])

  return (
    <div className="flex h-full flex-col bg-bg print:block print:h-auto">
      <header className="relative z-30 print:hidden flex h-14 shrink-0 items-center gap-2 max-sm:has-[[data-expiry-indicator],[data-wait-indicator]]:gap-1 border-b border-line bg-surface-solid/95 px-2 backdrop-blur sm:gap-5 sm:px-4">
        {/* El logo vuelve al inicio, como en cualquier sitio */}
        <Link
          to="/"
          aria-label="Ir al inicio"
          title="Ir al inicio"
          className="flex shrink-0 items-center gap-2.5 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          <LogoMark className="size-7" />
          <span className="hidden items-baseline gap-2 lg:flex">
            <span className="text-[19px] font-bold leading-none tracking-[-0.04em]">cas</span>
            <span className="border-l border-line-strong pl-2 text-[13px] font-medium leading-none text-muted">
              Plataforma GPS
            </span>
          </span>
        </Link>

        <nav className="flex shrink-0 items-center gap-1 rounded-xl border border-line bg-elevated p-1 max-sm:gap-0 max-sm:border-0 max-sm:bg-transparent max-sm:p-0">
          {pinned.map((i) => (
            <NavItem key={i.to} to={i.to} icon={i.icon} label={i.label} />
          ))}
          {/* Los ítems que no entran en teléfono se ven desde sm; en teléfono se listan en "Más" */}
          {spill.map((i) => (
            <NavItem key={i.to} to={i.to} icon={i.icon} label={i.label} className="max-sm:hidden" />
          ))}
          {(more.length > 0 || spill.length > 0) && <MoreMenu items={more} phoneItems={spill} />}
        </nav>

        {/* En teléfono los indicadores de vencimientos y esperas (si hay alertas) ocupa lugar: se aprietan los espacios para que el encabezado entre en 360px */}
        <div className="ml-auto flex shrink-0 items-center gap-1.5 max-sm:has-[[data-expiry-indicator],[data-wait-indicator]]:gap-0 sm:gap-4">
          <InstallButton className="max-sm:hidden" />
          <ExpiryIndicator />
          <WaitIndicator />
          <NotificationsMenu />
          <SocketStatus />
          <Clock />
          <UserMenu />
        </div>
      </header>

      <main className="relative min-h-0 flex-1 print:block">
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
        <div className="print:hidden">
          <EventToasts />
          {initial.isSuccess && <ConnectionLost />}
        </div>
      </main>
    </div>
  )
}

const NAV_BASE =
  'flex h-7 items-center justify-center gap-1.5 max-sm:h-10 max-sm:min-w-10 whitespace-nowrap rounded-lg px-2.5 text-sm font-medium leading-none transition-all [&_svg]:size-4 [&_svg]:shrink-0'
const navState = (active: boolean) =>
  active
    ? 'bg-brand/15 text-brand shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-brand)_35%,transparent)]'
    : 'text-muted hover:text-fg'
/** Igual que el estado activo, pero solo en teléfono (ítems que desde sm están inline) */
const NAV_ACTIVE_PHONE_ONLY =
  'max-sm:bg-brand/15 max-sm:text-brand max-sm:shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-brand)_35%,transparent)]'

/** Secciones secundarias agrupadas; el disparador se marca activo si la ruta es una de ellas */
function MoreMenu({ items, phoneItems }: { items: typeof NAV; phoneItems: typeof NAV }) {
  const [open, setOpen] = useState(false)
  const { pathname } = useLocation()
  const active = isGroupActive(
    pathname,
    items.map((i) => i.to),
  )
  const phoneActive = isGroupActive(
    pathname,
    phoneItems.map((i) => i.to),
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
          className={cn(
            NAV_BASE,
            navState(active),
            // Un ítem que desde sm está inline solo marca el disparador en teléfono
            !active && phoneActive && NAV_ACTIVE_PHONE_ONLY,
            // Sin ítems agrupados, desde sm el disparador sobra
            items.length === 0 && 'sm:hidden',
          )}
        >
          <MoreHorizontal />
          <span className="max-xl:hidden">Más</span>
        </button>
      )}
    >
      <div className="flex flex-col gap-1 p-1.5">
        {[...phoneItems.map((i) => ({ ...i, phoneOnly: true })), ...items.map((i) => ({ ...i, phoneOnly: false }))].map((i) => (
          <NavLink
            key={i.to}
            to={i.to}
            onClick={() => setOpen(false)}
            className={({ isActive }) =>
              cn(NAV_BASE, 'justify-start max-sm:h-10 max-sm:px-2.5', navState(isActive), i.phoneOnly && 'sm:hidden')
            }
          >
            {i.icon}
            {i.label}
          </NavLink>
        ))}
      </div>
    </Popover>
  )
}

function NavItem({
  to,
  icon,
  label,
  className,
}: {
  to: string
  icon: React.ReactNode
  label: string
  className?: string
}) {
  // La regla de activo es propia (isNavActive): NavLink no sabe que /units/:id también es "En vivo"
  const active = isNavActive(to, useLocation().pathname)
  return (
    <NavLink
      to={to}
      // Por debajo de xl solo queda el ícono (con 5 ítems con nombre la barra no entra): el nombre accesible sale de acá
      aria-label={label}
      title={label}
      aria-current={active ? 'page' : undefined}
      className={cn(NAV_BASE, navState(active), className)}
    >
      {icon}
      <span className="max-xl:hidden">{label}</span>
    </NavLink>
  )
}

function SocketStatus() {
  const socket = useLive((s) => s.socket)
  const meta = SOCKET_META[socket]
  return (
    <span
      // En teléfono, con los dos indicadores (vencimientos y esperas) a la vista, el encabezado no entra en 360px: el punto se oculta (el aviso de corte de conexión sigue sobre el mapa)
      className="flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11px] font-medium max-sm:[div:has([data-expiry-indicator]):has([data-wait-indicator])>&]:hidden"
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
    <div className="hidden text-right leading-none lg:block">
      <div className="data text-sm font-medium">{now.format('HH:mm:ss')}</div>
      <div className="eyebrow mt-1 !text-[9px]">{now.format('ddd D MMM')}</div>
    </div>
  )
}
