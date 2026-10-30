import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// Antes que nada: el aviso de "se puede instalar" llega una sola vez y no hay que perderlo
import './features/shell/installPrompt'
import { wantsLowData } from './components/map/loader'
import { prefetchMap } from './components/map/mapChunk'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

// El mapa pesa casi 1 MB: se baja en segundo plano cuando la página ya cargó y el navegador está libre,
// (salvo con Save-Data activado), así el login se pinta sin competir por red y el mapa ya viene en camino al entrar
const warmUpMap = () => {
  if (wantsLowData(navigator)) return
  const run = () => prefetchMap()
  if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 4000 })
  else setTimeout(run, 1500)
}
if (document.readyState === 'complete') warmUpMap()
else window.addEventListener('load', warmUpMap, { once: true })
