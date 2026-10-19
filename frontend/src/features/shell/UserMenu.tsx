import { KeyRound, LogOut } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Popover } from '@/components/Popover'
import { useLogout, useSession } from '@/features/auth/hooks'
import { cn } from '@/lib/utils'
import { ChangePasswordDialog } from './ChangePasswordDialog'
import { InstallMenuItem } from './InstallButton'
import { userDisplayName, userInitial } from './userDisplay'

/** Avatar de la barra: abre los datos de la cuenta y la salida de sesión */
export function UserMenu() {
  const user = useSession().data
  const logout = useLogout()
  const [open, setOpen] = useState(false)
  const [changingPassword, setChangingPassword] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const wasChanging = useRef(false)

  // useModal devolvería el foco al ítem del menú, que ya no existe: se lleva al avatar al cerrar el diálogo
  useEffect(() => {
    if (wasChanging.current && !changingPassword) triggerRef.current?.focus()
    wasChanging.current = changingPassword
  }, [changingPassword])

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        trigger={(props) => (
          <button
            {...props}
            ref={triggerRef}
            type="button"
            title="Cuenta"
            aria-label={`Cuenta de ${userDisplayName(user)}`}
            className={cn(
              'flex size-10 sm:size-8 items-center justify-center rounded-full transition-shadow hover:ring-2 hover:ring-brand/40',
              open && 'ring-2 ring-brand/60',
            )}
          >
            <span className="flex size-7 items-center justify-center rounded-full bg-gradient-to-br from-brand/40 to-indigo-500/40 text-xs font-semibold uppercase">
              {userInitial(user)}
            </span>
          </button>
        )}
      >
        <div className="border-b border-line px-4 py-3">
          <p className="truncate text-sm font-medium">{userDisplayName(user)}</p>
          {user?.email && user.email !== userDisplayName(user) && (
            <p className="truncate text-xs text-muted">{user.email}</p>
          )}
        </div>
        <div className="p-1.5">
          <InstallMenuItem onDone={() => setOpen(false)} />
          {/* Los usuarios temporales (link compartido) no tienen contraseña propia */}
          {!user?.temporary && (
            <button
              type="button"
              // El diálogo vive fuera del popover: cerrarlo no lo desmonta
              onClick={() => {
                setChangingPassword(true)
                setOpen(false)
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-fg sm:py-2"
            >
              <KeyRound className="size-4" />
              Cambiar contraseña
            </button>
          )}
          <button
            type="button"
            // El logout corre en el clic; cerrar el popover no lo interrumpe
            onClick={() => {
              logout.mutate()
              setOpen(false)
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-fg sm:py-2"
          >
            <LogOut className="size-4" />
            Salir
          </button>
        </div>
      </Popover>
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
    </>
  )
}
