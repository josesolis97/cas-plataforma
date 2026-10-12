/** Evento de Chrome/Edge/Android que permite mostrar el diálogo de instalación cuando uno quiera */
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

// El navegador avisa una sola vez por carga de página, apenas la PWA es instalable: muchas veces con
// el login en pantalla, antes de que exista el botón. Por eso se escucha desde el arranque (main.tsx)
// y el aviso queda guardado hasta que el botón lo use.
let deferred: BeforeInstallPromptEvent | null = null
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((l) => l())

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault()
  deferred = e as BeforeInstallPromptEvent
  notify()
})
window.addEventListener('appinstalled', () => {
  deferred = null
  notify()
})

export function subscribeInstallPrompt(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export const canInstall = () => deferred !== null

/** Muestra el diálogo de instalación. Cada aviso sirve una sola vez; si se rechaza, el navegador puede volver a ofrecerlo más adelante. */
export async function promptInstall() {
  const e = deferred
  if (!e) return
  deferred = null
  notify()
  await e.prompt()
  await e.userChoice
}
