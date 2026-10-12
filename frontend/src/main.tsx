import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
// Antes que nada: el aviso de "se puede instalar" llega una sola vez y no hay que perderlo
import './features/shell/installPrompt'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
