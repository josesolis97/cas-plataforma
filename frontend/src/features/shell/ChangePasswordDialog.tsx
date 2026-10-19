import { useRef, useState } from 'react'
import { ApiError } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { useChangePassword } from '@/features/auth/hooks'
import { validatePasswordChange, type PasswordForm } from '@/features/auth/passwordRules'
import { errorText } from '@/lib/errors'

const FIELDS = [
  { key: 'current', label: 'Contraseña actual', autoComplete: 'current-password' },
  { key: 'next', label: 'Nueva contraseña', autoComplete: 'new-password' },
  { key: 'confirm', label: 'Confirmar nueva contraseña', autoComplete: 'new-password' },
] as const

/** Diálogo para cambiar la contraseña de la cuenta en sesión */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const m = useChangePassword()
  const [form, setForm] = useState<PasswordForm>({ current: '', next: '', confirm: '' })
  // Los errores aparecen recién al tocar el campo o al intentar enviar
  const [touched, setTouched] = useState<Partial<Record<keyof PasswordForm, boolean>>>({})
  // Código de dos pasos: el campo aparece cuando la cuenta lo pide y queda visible para reintentar
  const [needsCode, setNeedsCode] = useState(false)
  const [code, setCode] = useState('')
  const [done, setDone] = useState(false)
  // Evita un segundo envío antes de que React refleje isPending
  const inFlight = useRef(false)
  const errors = validatePasswordChange(form)
  const valid = Object.keys(errors).length === 0

  const submit = () => {
    if (inFlight.current || done) return
    if (!valid) {
      setTouched({ current: true, next: true, confirm: true })
      return
    }
    inFlight.current = true
    m.mutate(
      { current: form.current, next: form.next, code: code.trim() || undefined },
      {
        onSuccess: () => {
          // No se conservan las contraseñas en la caché de mutaciones ni en el estado
          m.reset()
          setForm({ current: '', next: '', confirm: '' })
          setCode('')
          setDone(true)
        },
        onError: (e) => {
          if (e instanceof ApiError && e.code === 'totp_required') setNeedsCode(true)
        },
        onSettled: () => {
          inFlight.current = false
        },
      },
    )
  }

  return (
    <Shell title="Cambiar contraseña" busy={m.isPending} onClose={onClose}>
      {done ? (
        <div className="space-y-4">
          <p role="status" className="text-sm text-fg">
            Tu contraseña se cambió correctamente.
          </p>
          <div className="flex justify-end">
            <Button type="button" className="max-sm:h-11" onClick={onClose}>
              Cerrar
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {FIELDS.map(({ key, label, autoComplete }) => {
            const error = touched[key] ? errors[key] : undefined
            return (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={`pw-${key}`}>{label}</Label>
                <Input
                  id={`pw-${key}`}
                  type="password"
                  autoComplete={autoComplete}
                  className="max-sm:h-11"
                  value={form[key]}
                  disabled={m.isPending}
                  aria-invalid={!!error}
                  aria-describedby={error ? `pw-${key}-error` : undefined}
                  onChange={(e) => {
                    m.reset()
                    setForm((f) => ({ ...f, [key]: e.target.value }))
                  }}
                  onBlur={() => setTouched((t) => ({ ...t, [key]: true }))}
                />
                {error && (
                  <p id={`pw-${key}-error`} role="alert" className="text-xs text-red-400">
                    {error}
                  </p>
                )}
              </div>
            )
          })}
          {needsCode && (
            <div className="space-y-1.5">
              <Label htmlFor="pw-code">Código de verificación</Label>
              <Input
                id="pw-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                className="max-sm:h-11"
                value={code}
                disabled={m.isPending}
                onChange={(e) => {
                  m.reset()
                  setCode(e.target.value)
                }}
              />
            </div>
          )}
          {m.isError && (
            <p role="alert" className="text-xs text-red-400">
              {errorText(m.error)}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" className="max-sm:h-11" onClick={onClose} disabled={m.isPending}>
              Cancelar
            </Button>
            <Button type="submit" className="max-sm:h-11" disabled={m.isPending}>
              {m.isPending && <Spinner />}
              Cambiar contraseña
            </Button>
          </div>
        </form>
      )}
    </Shell>
  )
}
