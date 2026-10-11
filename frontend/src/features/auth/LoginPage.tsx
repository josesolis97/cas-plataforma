import { ArrowRight, BellRing, History, Lock, Radio, User } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { ApiError } from '@/api'
import { Logo } from '@/components/Logo'
import { Button } from '@/components/ui/button'
import { Input, Label } from '@/components/ui/input'
import { ServerDown } from '@/components/ServerDown'
import { Spinner } from '@/components/Spinner'
import { RETRY_UNREACHABLE_MS, useClearSessionData, useLogin, useSession } from './hooks'

export function LoginPage() {
  const session = useSession()
  const login = useLogin()
  useClearSessionData(session.isSuccess && !session.data)
  const navigate = useNavigate()
  const from = (useLocation().state as { from?: string } | null)?.from ?? '/'

  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const needsCode = login.error instanceof ApiError && login.error.code === 'totp_required'

  if (session.data) return <Navigate to={from} replace />
  if (session.isError) {
    return (
      <ServerDown
        error={session.error}
        onRetry={() => session.refetch()}
        retrying={session.isFetching}
        autoRetrySeconds={RETRY_UNREACHABLE_MS / 1000}
      />
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    login.mutate(
      { user: user.trim(), password, code: code.trim() || undefined },
      { onSuccess: () => navigate(from, { replace: true }) },
    )
  }

  return (
    <div className="relative min-h-full overflow-hidden bg-bg">
      {/* Fondo: cuadrícula técnica con resplandores */}
      <div className="tech-grid absolute inset-0 [mask-image:radial-gradient(ellipse_at_30%_50%,black_20%,transparent_75%)]" />
      <div className="absolute -left-40 top-1/4 size-[520px] rounded-full bg-brand/15 blur-[120px]" />
      <div className="absolute -bottom-40 right-0 size-[480px] rounded-full bg-indigo-600/15 blur-[120px]" />

      <div className="relative mx-auto grid min-h-screen max-w-7xl items-center gap-10 px-6 py-10 lg:grid-cols-[1.15fr_1fr] lg:px-10">
        {/* Presentación */}
        <section className="hidden flex-col gap-10 lg:flex">
          <Logo />
          <div className="space-y-5">
            <span className="inline-flex items-center gap-2 rounded-full border border-brand/30 bg-brand/10 px-3 py-1 text-xs font-medium text-brand">
              <span className="relative flex size-1.5">
                <span className="absolute inset-0 animate-ping rounded-full bg-brand" />
                <span className="size-1.5 rounded-full bg-brand" />
              </span>
              Telemetría en tiempo real
            </span>
            <h1 className="max-w-xl text-5xl font-semibold leading-[1.05] tracking-tight">
              Control total de tu flota,{' '}
              <span className="bg-gradient-to-r from-brand via-sky-400 to-indigo-400 bg-clip-text text-transparent">
                al segundo.
              </span>
            </h1>
            <p className="max-w-md text-base text-muted">
              Posición en vivo, recorridos, geocercas y alertas de todas tus unidades en una sola consola.
            </p>
          </div>
          <div className="flex items-center gap-10">
            <Radar />
            <div className="space-y-3">
              <Feature icon={<Radio />} title="Seguimiento en vivo" text="Actualización continua por WebSocket" />
              <Feature icon={<BellRing />} title="Alertas al instante" text="SOS, excesos y geocercas" />
              <Feature icon={<History />} title="Historial y reproducción" text="Revivé cada recorrido" />
            </div>
          </div>
        </section>

        {/* Acceso */}
        <section className="flex justify-center lg:justify-end">
          <form onSubmit={submit} className="glass w-full max-w-md animate-fade-in space-y-7 rounded-2xl p-8">
            <div className="lg:hidden">
              <Logo />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-2xl font-semibold tracking-tight">Iniciar sesión</h2>
              <p className="text-sm text-muted">Ingresá con tu usuario de la plataforma.</p>
            </div>

            <div className="space-y-4">
              <Field id="user" label="Usuario o email" icon={<User />}>
                <Input
                  id="user"
                  autoComplete="username"
                  autoFocus
                  required
                  className="h-11 pl-10"
                  value={user}
                  onChange={(e) => setUser(e.target.value)}
                />
              </Field>
              <Field id="password" label="Contraseña" icon={<Lock />}>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  className="h-11 pl-10"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              {(needsCode || code) && (
                <div className="space-y-1.5">
                  <Label htmlFor="code">Código de verificación</Label>
                  <Input
                    id="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    placeholder="123456"
                    autoFocus
                    className="data h-11 text-center text-lg tracking-[0.4em]"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                  />
                </div>
              )}
            </div>

            {login.error && (
              <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                {loginErrorMessage(login.error, needsCode && !!code)}
              </p>
            )}

            <Button type="submit" size="lg" className="group w-full" disabled={login.isPending}>
              {login.isPending ? (
                <Spinner className="text-current" />
              ) : (
                <>
                  Ingresar
                  <ArrowRight className="transition-transform group-hover:translate-x-0.5" />
                </>
              )}
            </Button>

            <p className="data text-center text-[11px] text-faint">Conexión cifrada · TLS</p>
          </form>
        </section>
      </div>
    </div>
  )
}

function Field({ id, label, icon, children }: { id: string; label: string; icon: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-faint [&_svg]:size-4">
          {icon}
        </span>
        {children}
      </div>
    </div>
  )
}

function Feature({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  return (
    <div className="glass flex items-center gap-3 rounded-xl px-4 py-3">
      <span className="flex size-9 items-center justify-center rounded-lg bg-brand/10 text-brand [&_svg]:size-4">
        {icon}
      </span>
      <div>
        <div className="text-sm font-medium">{title}</div>
        <div className="text-xs text-muted">{text}</div>
      </div>
    </div>
  )
}

/** Radar decorativo: anillos, barrido giratorio y puntos que titilan */
function Radar() {
  const blips = [
    { x: 64, y: 30, d: '0s' },
    { x: 28, y: 58, d: '1.4s' },
    { x: 72, y: 70, d: '2.6s' },
    { x: 44, y: 22, d: '3.8s' },
    { x: 55, y: 52, d: '0.8s' },
  ]
  return (
    <div className="relative size-64 shrink-0 rounded-full border border-brand/20 bg-brand/[0.03] shadow-[0_0_80px_-20px_var(--color-brand)]">
      {[0.25, 0.5, 0.75].map((r) => (
        <div
          key={r}
          className="absolute rounded-full border border-brand/15"
          style={{ inset: `${(r * 100) / 2}%` }}
        />
      ))}
      <div className="absolute inset-x-0 top-1/2 h-px bg-brand/15" />
      <div className="absolute inset-y-0 left-1/2 w-px bg-brand/15" />
      <div className="absolute inset-0 animate-sweep rounded-full bg-[conic-gradient(from_0deg,transparent_0deg,transparent_300deg,color-mix(in_srgb,var(--color-brand)_45%,transparent)_360deg)]" />
      {blips.map((b, i) => (
        <span
          key={i}
          className="absolute size-2 -translate-1/2 rounded-full bg-brand shadow-[0_0_10px_var(--color-brand)]"
          style={{ left: `${b.x}%`, top: `${b.y}%` }}
        >
          <span className="absolute inset-0 animate-ping rounded-full bg-brand" style={{ animationDelay: b.d }} />
        </span>
      ))}
      <div className="absolute left-1/2 top-1/2 size-2.5 -translate-1/2 rounded-full bg-fg shadow-[0_0_12px_white]" />
    </div>
  )
}

function loginErrorMessage(error: Error, codeSent: boolean) {
  if (!(error instanceof ApiError)) return 'Ocurrió un error inesperado.'
  switch (error.code) {
    case 'totp_required':
      return codeSent ? 'El código no es válido.' : 'Ingresá el código de tu app de autenticación.'
    case 'unauthorized':
      return 'Usuario o contraseña incorrectos.'
    case 'network':
      return 'No se pudo conectar con la plataforma. Revisá tu conexión a internet.'
    case 'unavailable':
      return 'El servidor de rastreo no responde. Probá de nuevo en unos minutos.'
    default:
      return error.message
  }
}
