import { useEffect, useState } from 'react'

/** useState que recuerda el valor en este navegador (preferencias de la vista) */
export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })

  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      // sin almacenamiento: la preferencia dura solo esta sesión
    }
  }, [key, value])

  return [value, setValue] as const
}
