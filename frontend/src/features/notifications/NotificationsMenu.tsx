import { Bell, BellOff, BellRing, MessageCircle, Smartphone } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { WHATSAPP_ENABLED } from '@/config'
import { useSession } from '@/features/auth/hooks'
import { cn } from '@/lib/utils'
import {
  ALERT_GROUPS,
  groupState,
  useAlerts,
  usePush,
  useSetAlertGroup,
  useSetPhone,
  useSetWhatsAppGroup,
  useTestWhatsApp,
  type AlertGroup,
} from './hooks'
import { playAlertSound, useSoundPref } from './alertSound'
import { normalizePhone } from './phone'

/** Botón de la barra: push en este dispositivo y qué alertas recibir */
export function NotificationsMenu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const push = usePush()

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const Icon = push.enabled ? BellRing : Bell
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Notificaciones"
        className={cn(
          'relative flex size-8 items-center justify-center rounded-lg transition-colors',
          open ? 'bg-brand/10 text-brand' : 'text-muted hover:bg-hover hover:text-fg',
        )}
      >
        <Icon className="size-4" />
        {push.enabled && <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-brand" />}
      </button>

      {open && (
        <div className="glass fixed inset-x-3 top-16 z-40 max-h-[calc(100dvh-5rem)] animate-fade-in overflow-y-auto rounded-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96">
          <DevicePush push={push} />
          <WhatsAppPhone />
          <AlertList />
        </div>
      )}
    </div>
  )
}

function DevicePush({ push }: { push: ReturnType<typeof usePush> }) {
  const { support, enabled, blocked, toggle, test } = push
  const status =
    support === 'not-configured'
      ? 'Las notificaciones push todavía no están configuradas en el servidor.'
      : support === 'ios-install'
        ? 'En iPhone: tocá Compartir → "Agregar a inicio" y abrí la app desde ese ícono para activarlas.'
        : support === 'unsupported'
          ? 'Este navegador no admite notificaciones push.'
          : toggle.isError
            ? toggle.error.message
            : blocked
              ? 'Bloqueadas en este navegador. Habilitalas desde el candado de la barra de direcciones.'
              : enabled
                ? 'Las alertas activadas llegan a este dispositivo aunque la app esté cerrada.'
                : 'Activalas para recibir las alertas aunque la app esté cerrada.'

  return (
    <div className="flex items-start gap-3 border-b border-line p-3">
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg',
          enabled ? 'bg-brand/15 text-brand' : 'bg-elevated text-faint',
        )}
      >
        {support === 'ok' && !blocked ? <Smartphone className="size-4" /> : <BellOff className="size-4" />}
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-sm font-medium">Notificaciones en este dispositivo</p>
        <p className={cn('mt-1 text-[11px]', toggle.isError ? 'text-red-400' : 'text-muted')}>{status}</p>
        {enabled && (
          <button
            onClick={() => test.mutate()}
            disabled={test.isPending}
            className="mt-2 text-[11px] font-medium text-brand hover:underline disabled:opacity-50"
          >
            {test.isPending
              ? 'Enviando…'
              : test.isSuccess
                ? 'Prueba enviada: debería llegar en unos segundos'
                : test.isError
                  ? `No se pudo enviar (${test.error.message}). Reintentar`
                  : 'Enviar notificación de prueba'}
          </button>
        )}
        <SoundToggle />
      </div>
      {toggle.isPending ? (
        <Spinner className="mt-1 size-4" />
      ) : (
        <div className="pt-1">
          <Switch
            checked={enabled}
            disabled={support !== 'ok' || (blocked && !enabled)}
            onChange={() => toggle.mutate(!enabled)}
          />
        </div>
      )}
    </div>
  )
}

/** Sonido de aviso de la app en este dispositivo (en Windows las push llegan mudas) */
function SoundToggle() {
  const enabled = useSoundPref((s) => s.enabled)
  const setEnabled = useSoundPref((s) => s.setEnabled)
  return (
    <div className="mt-2 flex items-center gap-2 text-[11px]">
      <Switch
        checked={enabled}
        onChange={() => {
          // El clic cuenta como interacción: desbloquea el audio del navegador
          if (!enabled) playAlertSound()
          setEnabled(!enabled)
        }}
      />
      <span className="font-medium text-fg">Sonido en este dispositivo</span>
      <button type="button" onClick={playAlertSound} className="font-medium text-brand hover:underline">
        Probar
      </button>
    </div>
  )
}

/** Celular del usuario: a dónde llegan los avisos por WhatsApp */
function WhatsAppPhone() {
  const user = useSession().data
  const setPhone = useSetPhone()
  const test = useTestWhatsApp()
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [invalid, setInvalid] = useState(false)
  if (!user) return null
  const readonly = user.readonly

  const startEdit = () => {
    setValue(user.phone ?? '')
    setInvalid(false)
    setPhone.reset()
    setEditing(true)
  }

  const save = (e: FormEvent) => {
    e.preventDefault()
    const phone = value.trim() ? normalizePhone(value) : null
    if (value.trim() && !phone) return setInvalid(true)
    setPhone.mutate(phone, { onSuccess: () => setEditing(false) })
  }

  const status = readonly
    ? 'Tu usuario es de solo lectura: el celular lo carga un administrador.'
    : !WHATSAPP_ENABLED
      ? 'Cargá tu celular: los avisos por WhatsApp se habilitan próximamente.'
      : user.phone
        ? 'Elegí abajo qué alertas te llegan por WhatsApp.'
        : 'Cargá tu celular para recibir alertas por WhatsApp.'

  return (
    <div className="flex items-start gap-3 border-b border-line p-3">
      <span
        className={cn(
          'flex size-9 shrink-0 items-center justify-center rounded-lg',
          user.phone ? 'bg-brand/15 text-brand' : 'bg-elevated text-faint',
        )}
      >
        <MessageCircle className="size-4" />
      </span>
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-sm font-medium">WhatsApp</p>
          {!editing && !readonly && (
            <button onClick={startEdit} className="text-[11px] font-medium text-brand hover:underline">
              {user.phone ? 'Cambiar' : 'Cargar celular'}
            </button>
          )}
        </div>
        {editing ? (
          <form onSubmit={save} className="mt-2 space-y-2">
            <Input
              autoFocus
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="11 2345-6789"
              value={value}
              onChange={(e) => {
                setValue(e.target.value)
                setInvalid(false)
              }}
              aria-invalid={invalid}
              className="h-8 text-[13px]"
            />
            <p className={cn('text-[11px]', invalid || setPhone.isError ? 'text-red-400' : 'text-muted')}>
              {invalid
                ? 'No parece un celular válido. Probá con el código de área, por ejemplo 11 2345-6789.'
                : setPhone.isError
                  ? `No se pudo guardar: ${setPhone.error.message}`
                  : 'Con código de área. Si no es de Argentina, empezá con + y el código del país.'}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={setPhone.isPending}>
                {setPhone.isPending ? 'Guardando…' : 'Guardar'}
              </Button>
            </div>
          </form>
        ) : (
          <>
            {user.phone && <p className="mt-1 font-mono text-[13px] tabular-nums">{user.phone}</p>}
            <p className="mt-1 text-[11px] text-muted">{status}</p>
            {WHATSAPP_ENABLED && user.phone && (
              <button
                onClick={() => test.mutate()}
                disabled={test.isPending}
                className="mt-2 text-[11px] font-medium text-brand hover:underline disabled:opacity-50"
              >
                {test.isPending
                  ? 'Enviando…'
                  : test.isSuccess
                    ? 'Prueba enviada: debería llegar en unos segundos'
                    : test.isError
                      ? `No se pudo enviar (${test.error.message}). Reintentar`
                      : 'Enviar WhatsApp de prueba'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function AlertList() {
  const readonly = useSession().data?.readonly ?? true
  const alerts = useAlerts()

  return (
    <div className="p-1.5">
      <div className="flex items-end gap-3 px-2 pb-1 pt-1.5">
        <p className="eyebrow flex-1">Alertas a recibir</p>
        {WHATSAPP_ENABLED && (
          <>
            <span className="eyebrow w-9 text-center">App</span>
            <span className="eyebrow w-9 text-center" title="WhatsApp">
              <MessageCircle className="mx-auto size-3.5" />
            </span>
          </>
        )}
      </div>
      {alerts.isPending ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : alerts.isError ? (
        <p className="px-2 py-3 text-xs text-red-400">No se pudo leer la configuración de alertas.</p>
      ) : (
        ALERT_GROUPS.map((g) => <AlertRow key={g.key} group={g} readonly={readonly} />)
      )}
      <p className="px-2 pb-1.5 pt-2 text-[11px] leading-snug text-faint">
        Se aplican a todas tus unidades: aviso en pantalla y, en los dispositivos activados, notificación push.
        {WHATSAPP_ENABLED && ' Por WhatsApp solo las alertas importantes: las muy frecuentes no están disponibles.'}
      </p>
    </div>
  )
}

function AlertRow({ group, readonly }: { group: AlertGroup; readonly: boolean }) {
  const alerts = useAlerts().data ?? []
  const hasPhone = !!useSession().data?.phone
  const set = useSetAlertGroup()
  const setWhatsApp = useSetWhatsAppGroup()
  const { enabled, external, withoutPush, whatsapp } = groupState(group, alerts)
  const error = set.error ?? setWhatsApp.error

  const hint = error
    ? `No se pudo cambiar: ${error.message}`
    : enabled && external
      ? withoutPush
        ? 'Configurada desde el backend, sin push: llega solo en pantalla'
        : 'Configurada desde el backend'
      : group.hint

  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-elevated">
      <div className="min-w-0 flex-1 leading-tight">
        <p className="text-[13px] font-medium">{group.label}</p>
        <p className={cn('mt-0.5 text-[11px]', error ? 'text-red-400' : 'text-muted')}>{hint}</p>
      </div>
      <div className="flex w-9 justify-center">
        {set.isPending ? (
          <Spinner className="size-4" />
        ) : (
          <Switch
            checked={enabled}
            disabled={readonly || (enabled && external)}
            onChange={() => set.mutate({ group, enabled: !enabled, alerts })}
            title={readonly ? 'Tu usuario es de solo lectura' : undefined}
          />
        )}
      </div>
      {WHATSAPP_ENABLED && (
        <div className="flex w-9 justify-center">
          {!group.whatsapp ? (
            <span className="text-xs text-faint" title="No disponible por WhatsApp: llegan demasiadas">
              —
            </span>
          ) : setWhatsApp.isPending ? (
            <Spinner className="size-4" />
          ) : (
            <Switch
              checked={whatsapp}
              disabled={readonly || (!hasPhone && !whatsapp)}
              onChange={() => setWhatsApp.mutate({ group, enabled: !whatsapp, alerts })}
              title={
                readonly
                  ? 'Tu usuario es de solo lectura'
                  : !hasPhone && !whatsapp
                    ? 'Primero cargá tu celular'
                    : whatsapp
                      ? 'Dejar de recibir por WhatsApp'
                      : 'Recibir por WhatsApp'
              }
            />
          )}
        </div>
      )}
    </div>
  )
}
