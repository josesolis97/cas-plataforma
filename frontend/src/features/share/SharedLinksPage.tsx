import { Check, Copy, Link2, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { useSession } from '@/features/auth/hooks'
import { Empty } from '@/features/reports/ui'
import { formatDateTime, formatRelative } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useAllShares, useMyShares, useRevokeShare } from './hooks'
import { ShareDialog } from './ShareDialog'
import type { AdminSharedLink, SharedLink } from './service'

type Tab = 'mine' | 'all'

/** "Links compartidos": los vigentes del usuario; los administradores ven y revocan los de todos */
export function SharedLinksPage() {
  const admin = useSession().data?.admin ?? false
  const [tab, setTab] = useState<Tab>('mine')
  const [creating, setCreating] = useState(false)

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">Links compartidos</h1>
            <p className="text-xs text-muted">
              Accesos de solo lectura a una unidad o a un grupo. Cada link funciona hasta que vence.
            </p>
          </div>
          <Button onClick={() => setCreating(true)}>
            <Plus />
            Nuevo link
          </Button>
        </div>

        {admin && (
          <nav className="glass flex w-fit gap-1 rounded-xl p-1">
            {(
              [
                ['mine', 'Mis links'],
                ['all', 'Todos los links'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                onClick={() => setTab(id)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-medium transition-all',
                  tab === id ? 'bg-brand/15 text-brand' : 'text-muted hover:text-fg',
                )}
              >
                {label}
              </button>
            ))}
          </nav>
        )}

        {tab === 'all' && admin ? <AllLinks /> : <MyLinks />}
      </div>
      {creating && <ShareDialog onClose={() => setCreating(false)} />}
    </div>
  )
}

function CopyButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(url)
          setCopied(true)
          setTimeout(() => setCopied(false), 2000)
        } catch {
          // Sin permiso para el portapapeles
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? 'Copiado' : 'Copiar'}
    </Button>
  )
}

function Row({ link, owner, action }: { link: SharedLink; owner?: string; action: React.ReactNode }) {
  return (
    <li className="glass flex items-center gap-3 rounded-2xl p-3 sm:p-4">
      <Link2 className="size-4 shrink-0 text-brand" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">
          {link.objectName}
          <span className="ml-2 text-[11px] font-normal text-faint">{link.kind === 'group' ? 'Grupo' : 'Unidad'}</span>
        </div>
        <div className="truncate text-xs text-muted" title={formatDateTime(link.expiresAt)}>
          {owner && <>De {owner} · </>}Vence {formatRelative(link.expiresAt)} · {formatDateTime(link.expiresAt)}
        </div>
      </div>
      {action}
    </li>
  )
}

function Status({ query, empty, children }: { query: { isPending: boolean; isError: boolean; error: unknown; data?: unknown[] }; empty: string; children: React.ReactNode }) {
  if (query.isPending) {
    return (
      <div className="flex justify-center p-8">
        <Spinner />
      </div>
    )
  }
  if (query.isError) {
    return <Empty>{query.error instanceof ApiError ? query.error.message : 'No se pudieron cargar los links'}</Empty>
  }
  if (!query.data?.length) return <Empty>{empty}</Empty>
  return <ul className="space-y-2">{children}</ul>
}

function MyLinks() {
  const shares = useMyShares()
  return (
    <Status query={shares} empty="No tenés links compartidos activos.">
      {shares.data?.map((s) => <Row key={s.id} link={s} action={<CopyButton url={s.url} />} />)}
    </Status>
  )
}

function AllLinks() {
  const shares = useAllShares(true)
  const revoke = useRevokeShare()
  const [confirming, setConfirming] = useState<AdminSharedLink | null>(null)

  return (
    <>
      <Status query={shares} empty="Nadie tiene links compartidos activos.">
        {shares.data?.map((s) => (
          <Row
            key={s.id}
            link={s}
            owner={`${s.ownerName || s.ownerEmail} (${s.ownerEmail})`}
            action={
              <>
                <CopyButton url={s.url} />
                <Button variant="outline" size="sm" onClick={() => setConfirming(s)}>
                  <Trash2 />
                  Revocar
                </Button>
              </>
            }
          />
        ))}
      </Status>
      {revoke.isError && <p className="text-xs text-red-400">No se pudo revocar el link, probá de nuevo.</p>}
      {confirming &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex animate-fade-in items-center justify-center bg-black/60 p-3 backdrop-blur-sm"
            onClick={() => setConfirming(null)}
          >
            <div
              role="alertdialog"
              className="glass w-full max-w-sm space-y-4 rounded-2xl p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <h2 className="text-base font-semibold">Revocar links</h2>
              <p className="text-sm text-muted">
                Se van a dejar de funcionar todos los links activos de {confirming.objectName} creados por{' '}
                {confirming.ownerName || confirming.ownerEmail}, no solo este.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setConfirming(null)}>
                  Cancelar
                </Button>
                <Button
                  disabled={revoke.isPending}
                  onClick={() => revoke.mutate(confirming.id, { onSettled: () => setConfirming(null) })}
                >
                  {revoke.isPending && <Spinner />}
                  Revocar
                </Button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
