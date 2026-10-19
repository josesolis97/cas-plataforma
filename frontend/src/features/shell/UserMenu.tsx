import { LogOut } from 'lucide-react'
import { useState } from 'react'
import { Popover } from '@/components/Popover'
import { useLogout, useSession } from '@/features/auth/hooks'
import { cn } from '@/lib/utils'
import { InstallMenuItem } from './InstallButton'
import { userDisplayName, userInitial } from './userDisplay'

/** Avatar de la barra: abre los datos de la cuenta y la salida de sesión */
export function UserMenu() {
  const user = useSession().data
  const logout = useLogout()
  const [open, setOpen] = useState(false)

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      trigger={(props) => (
        <button
          {...props}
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
        <button
          type="button"
          // El logout corre en el clic; cerrar el popover no lo interrumpe
          onClick={() => {
            logout.mutate()
            setOpen(false)
          }}
          className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-muted transition-colors hover:bg-hover hover:text-fg"
        >
          <LogOut className="size-4" />
          Salir
        </button>
      </div>
    </Popover>
  )
}
