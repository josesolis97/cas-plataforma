import { Bell, BellOff, BellRing, Smartphone } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { OverlapConfirm } from '@/components/OverlapConfirm'
import { Spinner } from '@/components/Spinner'
import { Switch } from '@/components/ui/switch'
import { useSession } from '@/features/auth/hooks'
import { OVERLAP_HINT } from '@/lib/alertGate'
import { shouldCloseMenu, useExclusiveOpen } from '@/lib/popover'
import { cn } from '@/lib/utils'
import {
  ALERT_GROUPS,
  groupState,
  useAlerts,
  usePush,
  useSetAlertGroup,
  type AlertGroup,
} from './hooks'
import { playAlertSound, useSoundPref } from './alertSound'

/** Botón de la barra: push en este dispositivo y qué alertas recibir */
export function NotificationsMenu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const push = usePush()
  useExclusiveOpen(useId(), open, () => setOpen(false))

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (!shouldCloseMenu(e, ref.current, !!document.querySelector('[role="dialog"]'))) return
      // Esc consumido: las capas de más afuera (el cajón de la lista) no deben cerrarse también
      if (e.type === 'keydown') e.preventDefault()
      setOpen(false)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])

  const Icon = push.enabled ? BellRing : Bell
  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        title="Notificaciones"
        className={cn(
          'relative flex size-10 sm:size-8 items-center justify-center rounded-lg transition-colors',
          open ? 'bg-brand/10 text-brand' : 'text-muted hover:bg-hover hover:text-fg',
        )}
      >
        <Icon className="size-4" />
        {push.enabled && <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-brand" />}
      </button>

      {open && (
        <div className="glass fixed inset-x-3 top-16 z-40 max-h-[calc(100dvh-5rem)] animate-fade-in overflow-y-auto rounded-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96">
          <DevicePush push={push} />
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
          if (!enabled) void playAlertSound({ force: true })
          setEnabled(!enabled)
        }}
      />
      <span className="font-medium text-fg">Sonido en este dispositivo</span>
      <button type="button" onClick={() => void playAlertSound({ force: true })} className="font-medium text-brand hover:underline">
        Probar
      </button>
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
      </p>
    </div>
  )
}

function AlertRow({ group, readonly }: { group: AlertGroup; readonly: boolean }) {
  const alerts = useAlerts().data ?? []
  const set = useSetAlertGroup()
  const { enabled, external, withoutPush, mayOverlap } = groupState(group, alerts)
  const [asking, setAsking] = useState(false)
  const error = set.error

  const toggle = (confirmed: boolean) =>
    set.mutate(
      { group, enabled: !enabled, alerts, confirmed },
      { onSuccess: (result) => setAsking(result === 'confirm') },
    )

  const hint = error
    ? `No se pudo cambiar: ${error.message}`
    : enabled && external
      ? withoutPush
        ? 'Configurada desde el backend, sin push: llega solo en pantalla'
        : 'Configurada desde el backend'
      : mayOverlap
        ? OVERLAP_HINT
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
            onChange={() => toggle(false)}
            title={readonly ? 'Tu usuario es de solo lectura' : undefined}
          />
        )}
      </div>
      {asking && (
        <OverlapConfirm
          name={group.label}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false)
            toggle(true)
          }}
        />
      )}
    </div>
  )
}
