import { MonitorDown } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { Button } from '@/components/ui/button'
import { canInstall, promptInstall, subscribeInstallPrompt } from './installPrompt'

/**
 * Botón "Instalar app": aparece solo si el navegador ofrece instalar la PWA y todavía no está instalada.
 * Safari (iPhone) no avisa: ahí se instala con Compartir → "Agregar a inicio".
 */
export function InstallButton() {
  const available = useSyncExternalStore(subscribeInstallPrompt, canInstall)

  if (!available) return null
  return (
    <Button
      variant="outline"
      size="sm"
      title="Instalar la plataforma como aplicación"
      onClick={() => void promptInstall()}
    >
      <MonitorDown />
      <span className="max-md:hidden">Instalar app</span>
    </Button>
  )
}
