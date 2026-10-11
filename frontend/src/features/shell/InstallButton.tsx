import { MonitorDown } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'

/** Evento de Chrome/Edge/Android que permite mostrar el diálogo de instalación cuando uno quiera */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

/**
 * Botón "Instalar app": aparece solo si el navegador ofrece instalar la PWA y todavía no está instalada.
 * Safari (iPhone) no avisa: ahí se instala con Compartir → "Agregar a inicio".
 */
export function InstallButton() {
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null)

  useEffect(() => {
    const offer = (e: Event) => {
      e.preventDefault()
      setPrompt(e as BeforeInstallPromptEvent)
    }
    const installed = () => setPrompt(null)
    window.addEventListener('beforeinstallprompt', offer)
    window.addEventListener('appinstalled', installed)
    return () => {
      window.removeEventListener('beforeinstallprompt', offer)
      window.removeEventListener('appinstalled', installed)
    }
  }, [])

  if (!prompt) return null
  return (
    <Button
      variant="outline"
      size="sm"
      title="Instalar la plataforma como aplicación"
      onClick={async () => {
        await prompt.prompt()
        await prompt.userChoice
        setPrompt(null)
      }}
    >
      <MonitorDown />
      <span className="max-md:hidden">Instalar app</span>
    </Button>
  )
}
