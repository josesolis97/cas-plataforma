import { useEffect, useState } from 'react'

export const PLAYBACK_SPEEDS = [1, 2, 4, 8, 16] as const
const BASE_INTERVAL_MS = 400

/**
 * Avanza un índice sobre los puntos del recorrido a la velocidad elegida.
 * Vuelve al inicio cada vez que cambia `track` (otro recorrido).
 */
export function usePlayback(track: unknown[]) {
  const length = track.length
  const [index, setIndex] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<(typeof PLAYBACK_SPEEDS)[number]>(4)

  const [prevTrack, setPrevTrack] = useState(track)
  if (prevTrack !== track) {
    setPrevTrack(track)
    setIndex(0)
    setPlaying(false)
  }
  const atEnd = index >= length - 1
  // Al llegar al final se detiene sola
  const isPlaying = playing && !atEnd

  useEffect(() => {
    if (!isPlaying) return
    const t = setInterval(() => setIndex((i) => Math.min(i + 1, length - 1)), BASE_INTERVAL_MS / speed)
    return () => clearInterval(t)
  }, [isPlaying, speed, length])

  const toggle = () => {
    if (isPlaying) return setPlaying(false)
    if (atEnd) setIndex(0)
    setPlaying(true)
  }

  const seek = (i: number) => {
    if (!isPlaying) setPlaying(false)
    setIndex(i)
  }

  return { index, seek, playing: isPlaying, toggle, speed, setSpeed }
}
