import { Download, FileSpreadsheet, FileText } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { NavLink } from 'react-router'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/input'
import { useGroups } from '@/features/live/useCatalog'
import { cn } from '@/lib/utils'

// Piezas comunes de las pantallas de reportes

const TABS = [
  { to: '/reports', label: 'Geocercas' },
  { to: '/reports/km', label: 'Kilometraje' },
  { to: '/reports/route', label: 'Recorrido' },
  { to: '/reports/waits', label: 'Tiempos de espera' },
]

/** Solo aparece si algún grupo visible tiene activado el control de ralentí */
const IDLE_TAB = { to: '/reports/idle', label: 'Ralentí' }

export function ReportTabs() {
  const idleOn = useGroups().data?.some((g) => g.idleMinutes !== undefined) ?? false
  const tabs = idleOn ? [...TABS, IDLE_TAB] : TABS
  return (
    <nav aria-label="Reportes" className="glass flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl p-1">
      {tabs.map((t) => (
        <NavLink
          key={t.to}
          to={t.to}
          end
          // The nav scrolls sideways on phones and the browser does not always bring a keyboard-focused tab fully into view
          onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
          className={({ isActive }) =>
            cn(
              'shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
              isActive ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
            )
          }
        >
          {t.label}
        </NavLink>
      ))}
    </nav>
  )
}

/** Sub-vistas de un reporte ya generado (Por día | Viajes, Cronológico | Por unidad | Resumen…) */
export function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: readonly { id: T; label: string }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <nav aria-label="Secciones del reporte" className="glass flex w-fit gap-1 rounded-xl p-1">
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          aria-pressed={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            'rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
            value === t.id ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
          )}
        >
          {t.label}
        </button>
      ))}
    </nav>
  )
}

export function Field({ label, htmlFor, children }: { label: string; htmlFor: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  )
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="glass rounded-2xl p-3 sm:p-4">
      <div className="eyebrow">{label}</div>
      <div className="data mt-1 text-lg font-semibold sm:text-2xl">{value}</div>
    </div>
  )
}

export function Th({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <th className={cn('whitespace-nowrap px-4 py-2 font-medium', className)} title={title}>
      {children}
    </th>
  )
}

export function Td({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <td className={cn('whitespace-nowrap px-4 py-2', className)} title={title}>
      {children}
    </td>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="glass flex justify-center rounded-2xl p-8 text-center text-sm text-muted">{children}</div>
}

/** Botones para descargar el reporte en CSV, en Excel y, si la pantalla lo ofrece, en PDF */
export function ExportButtons({
  onCsv,
  onXlsx,
  onPdf,
}: {
  onCsv?: () => void
  onXlsx: () => Promise<void>
  onPdf?: () => Promise<void>
}) {
  const [busy, setBusy] = useState<'xlsx' | 'pdf' | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const run = (kind: 'xlsx' | 'pdf', fn: () => Promise<void>) => async () => {
    setBusy(kind)
    setFailed(null)
    try {
      await fn()
    } catch {
      setFailed(kind === 'xlsx' ? 'Excel' : 'PDF')
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="flex items-center gap-2">
      {failed && <span className="text-xs text-red-400">No se pudo generar el {failed}</span>}
      {onCsv && (
        <Button variant="outline" size="sm" onClick={onCsv}>
          <Download />
          CSV
        </Button>
      )}
      <Button variant="outline" size="sm" onClick={run('xlsx', onXlsx)} disabled={busy !== null}>
        {busy === 'xlsx' ? <Spinner className="size-4" /> : <FileSpreadsheet />}
        Excel
      </Button>
      {onPdf && (
        <Button variant="outline" size="sm" onClick={run('pdf', onPdf)} disabled={busy !== null}>
          {busy === 'pdf' ? <Spinner className="size-4" /> : <FileText />}
          {busy === 'pdf' ? 'Generando PDF…' : 'PDF'}
        </Button>
      )}
    </div>
  )
}
