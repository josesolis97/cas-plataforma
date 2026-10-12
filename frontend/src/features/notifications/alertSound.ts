import { useEffect } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// Sonido de aviso dentro de la app. En Windows las push llegan mudas (lo decide el sistema),
// así que el service worker avisa a las pestañas abiertas y acá se toca un tono sintetizado.

const THROTTLE_MS = 2000
const LOCK_HOLD_MS = 1500

/** En pantallas táctiles el sistema ya suena: arranca apagado para no duplicar */
const isTouchDevice = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

interface SoundPref {
  enabled: boolean
  setEnabled: (enabled: boolean) => void
}

/** Preferencia "sonido en este dispositivo": una sola fuente para el hook y el interruptor */
export const useSoundPref = create<SoundPref>()(
  persist(
    (set) => ({
      enabled: !isTouchDevice(),
      setEnabled: (enabled) => set({ enabled }),
    }),
    { name: 'notifications.sound', partialize: (s) => ({ enabled: s.enabled }) },
  ),
)

let ctx: AudioContext | null = null
let lastPlayed = 0

/** Dos tonos cortos y suaves (campanita). No hace nada si el navegador bloquea el audio */
export function playAlertSound() {
  const now = Date.now()
  if (now - lastPlayed < THROTTLE_MS) return
  lastPlayed = now
  try {
    ctx ??= new AudioContext()
    const audio = ctx
    if (audio.state === 'suspended') void audio.resume().catch(() => undefined)
    const start = audio.currentTime + 0.02
    // Mi5 y luego La5
    ;[659.25, 880].forEach((freq, i) => {
      const t = start + i * 0.16
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35)
      osc.connect(gain).connect(audio.destination)
      osc.start(t)
      osc.stop(t + 0.4)
    })
  } catch {
    // sin audio o bloqueado por el navegador: el aviso queda sin sonido
  }
}

/** Con varias pestañas abiertas, suena solo una: la que toma el lock primero */
function playOnce() {
  if (!navigator.locks) return playAlertSound()
  void navigator.locks
    .request('cas-alert-sound', { ifAvailable: true }, async (lock) => {
      if (!lock) return
      playAlertSound()
      await new Promise((resolve) => setTimeout(resolve, LOCK_HOLD_MS))
    })
    .catch(() => undefined)
}

/** Suena cuando el service worker avisa que llegó una push (si el sonido está activado) */
export function useAlertSound() {
  const enabled = useSoundPref((s) => s.enabled)
  useEffect(() => {
    if (!enabled || !('serviceWorker' in navigator)) return
    const onMessage = (e: MessageEvent) => {
      if ((e.data as { type?: string } | null)?.type === 'push-alert') playOnce()
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [enabled])
}
