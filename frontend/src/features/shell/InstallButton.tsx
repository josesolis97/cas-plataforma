import { MonitorDown } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { canInstall, promptInstall, subscribeInstallPrompt } from './installPrompt'

/**
 * Botón "Instalar app": aparece solo si el navegador ofrece instalar la PWA y todavía no está instalada.
 * Safari (iPhone) no avisa: ahí se instala con Compartir → "Agregar a inicio".
 */
export function InstallButton({ className }: { className?: string }) {
  const available = useSyncExternalStore(subscribeInstallPrompt, canInstall)

  if (!available) return null
  return (
    <Button
      variant="outline"
      size="sm"
      className={className}
      title="Instalar la plataforma como aplicación"
      onClick={() => void promptInstall()}
    >
      <MonitorDown />
      <span className="max-md:hidden">Instalar app</span>
    </Button>
  )
}

/** Opción "Instalar app" del menú de la cuenta: en teléfono el botón de la barra no entra */
export function InstallMenuItem({ onDone }: { onDone: () => void }) {
  const available = useSyncExternalStore(subscribeInstallPrompt, canInstall)

  if (!available) return null
  return (
    <button
      type="button"
      onClick={() => {
        onDone()
        void promptInstall()
      }}
      className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-sm text-muted transition-colors hover:bg-hover hover:text-fg sm:hidden"
    >
      <MonitorDown className="size-4" />
      Instalar app
    </button>
  )
}
