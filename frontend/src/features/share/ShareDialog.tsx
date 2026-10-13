import { Check, Copy, MessageCircle, Share2, X } from 'lucide-react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { GROUP_PREFIX, useGroupNames, useGroups } from '@/features/live/useCatalog'
import { UnitSelect } from '@/features/live/UnitSelect'
import { useUnitRows } from '@/features/live/useUnitRows'
import { dayjs, formatDateTime } from '@/lib/format'
import { cn } from '@/lib/utils'
import { useCreateShare } from './hooks'
import { AlreadySharedError, CooldownError, DURATIONS, shareMessage, whatsappUrl, type CreatedShare, type ShareTarget } from './service'

interface Props {
  /** Valor inicial del selector: id de unidad, "group:<id>" o vacío para elegir */
  initialTarget?: string
  onClose: () => void
}

const parseTarget = (value: string): ShareTarget | null => {
  if (value.startsWith(GROUP_PREFIX)) {
    const id = Number(value.slice(GROUP_PREFIX.length))
    return Number.isInteger(id) && id > 0 ? { kind: 'group', id } : null
  }
  const id = Number(value)
  return Number.isInteger(id) && id > 0 ? { kind: 'device', id } : null
}

const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

/** Crea un link de solo lectura a una unidad o a un grupo, con vencimiento */
export function ShareDialog({ initialTarget = '', onClose }: Props) {
  const [value, setValue] = useState(initialTarget)
  const [hours, setHours] = useState<number>(24)
  const [created, setCreated] = useState<{ link: CreatedShare; name: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const create = useCreateShare()
  const [openedAt] = useState(() => Date.now())
  /** Cuando la unidad ya está compartida: hasta cuándo vale el link vigente (el nuevo no puede vencer después) */
  const [activeUntil, setActiveUntil] = useState<number | null>(null)
  const rows = useUnitRows()
  const groupNames = useGroupNames(useGroups().data)

  const target = parseTarget(value)
  const nameOf = (t: ShareTarget) =>
    t.kind === 'device'
      ? (rows.find((r) => r.unit.id === t.id)?.unit.name ?? 'la unidad')
      : `el grupo ${groupNames.get(t.id) ?? ''}`.trim()

  const submit = () => {
    if (!target) return
    create.mutate(
      { target, hours },
      {
        onSuccess: (link) => setCreated({ link, name: nameOf(target) }),
        onError: (e) => {
          if (!(e instanceof AlreadySharedError)) return
          const until = Date.parse(e.activeUntil)
          setActiveUntil(until)
          // Deja elegida la duración más larga que entra
          const fitting = DURATIONS.filter((d) => openedAt + d.hours * 3_600_000 <= until)
          if (fitting.length) setHours(fitting[fitting.length - 1]!.hours)
        },
      },
    )
  }

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Sin permiso para el portapapeles: el link queda seleccionado en el campo para copiarlo a mano
    }
  }

  const fits = (h: number) => activeUntil === null || openedAt + h * 3_600_000 <= activeUntil
  const errorMessage =
    create.error instanceof AlreadySharedError
      ? `Ya está compartida hasta ${formatDateTime(create.error.activeUntil)}. Podés generar un link que venza antes o igual.`
      : create.error instanceof CooldownError
        ? `El link anterior venció hace poco. Podés volver a compartir a partir de las ${dayjs(create.error.availableAt).format('HH:mm')}.`
        : create.error instanceof ApiError
          ? create.error.message
          : 'No se pudo generar el link'

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in items-end justify-center bg-black/60 p-3 backdrop-blur-sm sm:items-center"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Compartir ubicación"
        className="glass w-full max-w-md space-y-4 rounded-2xl p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Compartir ubicación</h2>
            <p className="mt-1 text-xs text-muted">
              Quien tenga el link verá la ubicación en tiempo real, sin poder cambiar nada, hasta que venza o lo revoques.
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" onClick={onClose} title="Cerrar">
            <X />
          </Button>
        </header>

        {created ? (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="share-url">Link</Label>
              <Input
                id="share-url"
                readOnly
                value={created.link.url}
                onFocus={(e) => e.currentTarget.select()}
                className="data text-xs"
              />
              <p className="text-xs text-muted">Vence el {formatDateTime(created.link.expiresAt)}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => copy(created.link.url)}>
                {copied ? <Check /> : <Copy />}
                {copied ? 'Copiado' : 'Copiar'}
              </Button>
              <a
                href={whatsappUrl(shareMessage(created.name, created.link.url))}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center justify-center gap-2 rounded-lg border border-line bg-elevated px-3 text-xs font-medium transition-colors hover:border-line-strong hover:bg-hover [&_svg]:size-4"
              >
                <MessageCircle />
                WhatsApp
              </a>
              {canNativeShare && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void navigator
                      .share({ title: 'Ubicación en vivo', text: shareMessage(created.name, ''), url: created.link.url })
                      .catch(() => undefined)
                  }
                >
                  <Share2 />
                  Compartir
                </Button>
              )}
            </div>
            <div className="flex justify-end">
              <Button onClick={onClose}>Listo</Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="share-target">Qué compartir</Label>
              <UnitSelect id="share-target" value={value} onChange={(v) => { setValue(v); setActiveUntil(null) }} groups />
            </div>
            <div className="space-y-1.5">
              <Label>Duración del link</Label>
              <div className="grid grid-cols-3 gap-2">
                {DURATIONS.map((d) => (
                  <button
                    key={d.hours}
                    type="button"
                    disabled={!fits(d.hours)}
                    onClick={() => setHours(d.hours)}
                    className={cn(
                      'h-9 rounded-lg border text-sm font-medium transition-all disabled:cursor-not-allowed disabled:opacity-40',
                      hours === d.hours
                        ? 'border-brand/50 bg-brand/15 text-brand'
                        : 'border-line bg-elevated text-muted hover:border-line-strong hover:text-fg',
                    )}
                  >
                    {d.label}
                  </button>
                ))}
              </div>
            </div>
            {create.isError && <p className="text-xs text-red-400">{errorMessage}</p>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                Cancelar
              </Button>
              <Button type="submit" disabled={!target || create.isPending || !fits(hours)}>
                {create.isPending && <Spinner />}
                Crear link
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>,
    document.body,
  )
}
