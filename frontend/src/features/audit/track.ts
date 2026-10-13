// Registra en el servicio de auditoría quién usa la app y desde qué dispositivo.
// Es "dispara y olvida": nunca bloquea ni rompe la interfaz si /audit falla.

type VisitKind = 'login' | 'open'

interface UaBrand {
  brand: string
  version: string
}
interface UserAgentData {
  brands: UaBrand[]
  mobile: boolean
  platform: string
  getHighEntropyValues(hints: string[]): Promise<Partial<{ platformVersion: string; model: string; fullVersionList: UaBrand[] }>>
}

// Una carga de página registra a lo sumo una "apertura", y ninguna si ya se registró el ingreso
let sentThisPageLoad = false

async function collectUaData() {
  const uaData = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData
  if (!uaData) return undefined
  const base = { brands: uaData.brands, mobile: uaData.mobile, platform: uaData.platform }
  try {
    return { ...base, ...(await uaData.getHighEntropyValues(['platformVersion', 'model', 'fullVersionList'])) }
  } catch {
    return base
  }
}

const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true

export async function trackVisit(kind: VisitKind): Promise<void> {
  if (kind === 'open' && sentThisPageLoad) return
  sentThisPageLoad = true
  try {
    await fetch('/audit/visit', {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind,
        standalone: isStandalone(),
        screen: `${screen.width}x${screen.height}`,
        language: navigator.language,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        maxTouchPoints: navigator.maxTouchPoints,
        uaData: await collectUaData(),
      }),
    })
  } catch {
    // La auditoría es secundaria: si falla, la app sigue igual
  }
}
