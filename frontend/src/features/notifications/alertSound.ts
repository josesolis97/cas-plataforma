import { useEffect } from 'react'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  awaitReady,
  BLOB_WAIT_MS,
  canCompeteForLock,
  isCurrent,
  lockHoldMs,
  shouldPlay,
  unlockStep,
  type UnlockEvent,
  type UnlockState,
} from './alertSoundLogic'

const SOUND_URL = '/sounds/alarm.mp3'
const UNLOCK_EVENTS = ['click', 'touchend', 'keydown'] as const

// Sonido de aviso dentro de la app. En Windows las push llegan mudas (lo decide el sistema),
// así que el service worker avisa a las pestañas abiertas y acá se toca alarm.mp3.
// alarm.mp3 viene de traccar-web (Apache-2.0), ver frontend/THIRD_PARTY_NOTICES.md.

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

// Singleton del clip: se precarga como blob (Safari no se lleva bien con Range) y no depende de la preferencia
let audio: HTMLAudioElement | null = null
let blobUrl: string | null = null
let preloadPromise: Promise<void> | null = null
let unlockState: UnlockState = 'waiting'
let unlockPromise: Promise<void> | null = null
let clipMs = 0
let generation = 0

/** Dos tonos cortos y suaves (campanita): respaldo si el clip no está listo o falla */
function playBeep() {
  try {
    ctx ??= new AudioContext()
    const ac = ctx
    if (ac.state === 'suspended') void ac.resume().catch(() => undefined)
    const start = ac.currentTime + 0.02
    // Mi5 y luego La5
    ;[659.25, 880].forEach((freq, i) => {
      const t = start + i * 0.16
      const osc = ac.createOscillator()
      const gain = ac.createGain()
      osc.type = 'sine'
      osc.frequency.value = freq
      gain.gain.setValueAtTime(0.0001, t)
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35)
      osc.connect(gain).connect(ac.destination)
      osc.start(t)
      osc.stop(t + 0.4)
    })
  } catch {
    // sin audio o bloqueado por el navegador: el aviso queda sin sonido
  }
}

function step(event: UnlockEvent) {
  const next = unlockStep(unlockState, event)
  unlockState = next.state
  if (next.removeListeners) detachUnlock()
  return next
}

function onGesture() {
  const a = audio
  if (!a) return
  // Ya está sonando una alerta real: el desbloqueo no hace falta y no hay que tocarla
  if (!a.paused && unlockState !== 'unlocking') {
    unlockState = 'unlocked'
    detachUnlock()
    return
  }
  if (!step('trigger').play) return
  const gen = generation
  a.muted = true
  unlockPromise = a
    .play()
    .then(() => {
      if (!isCurrent(gen, generation)) return
      a.pause()
      a.currentTime = 0
      a.muted = false
      step('resolved')
    })
    .catch((err: unknown) => {
      if (!isCurrent(gen, generation)) return
      a.muted = false
      // Solo NotAllowedError (falta un gesto) deja los listeners armados; otro error usa el tono
      step((err as { name?: string } | null)?.name === 'NotAllowedError' ? 'rejected' : 'failed')
    })
    .finally(() => {
      if (isCurrent(gen, generation)) unlockPromise = null
    })
}

function attachUnlock() {
  UNLOCK_EVENTS.forEach((e) => window.addEventListener(e, onGesture, true))
}
function detachUnlock() {
  UNLOCK_EVENTS.forEach((e) => window.removeEventListener(e, onGesture, true))
}

/** Baja alarm.mp3 una sola vez; recién con el blob listo se arma el desbloqueo por gesto */
function preload(): Promise<void> {
  if (preloadPromise) return preloadPromise
  const gen = generation
  preloadPromise = fetch(SOUND_URL)
    .then((r) => {
      if (!r.ok) throw new Error('sound')
      return r.blob()
    })
    .then((blob) => {
      if (gen !== generation) return
      blobUrl = URL.createObjectURL(blob)
      const a = new Audio(blobUrl)
      a.preload = 'auto'
      a.addEventListener('loadedmetadata', () => (clipMs = a.duration * 1000))
      audio = a
      step('ready')
      attachUnlock()
    })
  preloadPromise.catch(() => {
    if (gen === generation) preloadPromise = null
  })
  return preloadPromise
}

function teardown() {
  generation++
  detachUnlock()
  audio?.pause()
  if (blobUrl) URL.revokeObjectURL(blobUrl)
  if (audio) audio.src = ''
  audio = blobUrl = preloadPromise = unlockPromise = null
  unlockState = 'waiting'
  clipMs = 0
}

/**
 * Suena alarm.mp3. La preferencia solo frena el auto-play; `force` (botón de prueba) la ignora.
 * Si el clip no está listo espera hasta ~2 s y, si no llega, toca el tono sintetizado.
 */
export async function playAlertSound({ force = false }: { force?: boolean } = {}) {
  const now = Date.now()
  if (!shouldPlay({ enabled: useSoundPref.getState().enabled, force, now, last: lastPlayed })) return
  // El intento solo consume la ventana de 2 s si el clip o el tono realmente arrancó
  const beep = () => {
    playBeep()
    lastPlayed = now
  }
  if (!audio && (await awaitReady(preload(), BLOB_WAIT_MS)) === 'timeout') return beep()
  // Si hay un desbloqueo en curso, esperarlo: nunca suena mudo ni lo pausa el desbloqueo
  if (unlockPromise) await unlockPromise
  const a = audio
  if (!a || unlockState === 'broken') return beep()
  a.currentTime = 0
  await a.play().then(() => {
    lastPlayed = now
  }, beep)
}

/** Con varias pestañas abiertas, suena solo una: la que toma el lock primero */
function playOnce() {
  if (!navigator.locks) return void playAlertSound()
  // Una pestaña que no puede sonar no compite: así no le roba el lock a una que sí puede
  if (!canCompeteForLock({ unlockState, hidden: document.hidden })) return
  void navigator.locks
    .request('cas-alert-sound', { ifAvailable: true }, async (lock) => {
      if (!lock) return
      void playAlertSound()
      await new Promise((resolve) => setTimeout(resolve, lockHoldMs(clipMs)))
    })
    .catch(() => undefined)
}

/** Suena cuando el service worker avisa que llegó una push (si el sonido está activado) */
export function useAlertSound() {
  // El clip se precarga siempre, con la preferencia apagada también (el botón de prueba lo necesita)
  useEffect(() => {
    void preload().catch(() => undefined)
    return teardown
  }, [])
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
