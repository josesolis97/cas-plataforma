/** Largo mínimo de la contraseña nueva */
export const MIN_PASSWORD_LENGTH = 6

export interface PasswordForm {
  current: string
  next: string
  confirm: string
}

export type PasswordErrors = Partial<Record<keyof PasswordForm, string>>

/** Reglas del cambio de contraseña. Sin recortar espacios: son caracteres válidos */
export function validatePasswordChange({ current, next, confirm }: PasswordForm): PasswordErrors {
  const errors: PasswordErrors = {}
  if (!current) errors.current = 'Ingresá tu contraseña actual'
  if (!next) errors.next = 'Ingresá la nueva contraseña'
  else if (next.length < MIN_PASSWORD_LENGTH) errors.next = `Debe tener al menos ${MIN_PASSWORD_LENGTH} caracteres`
  else if (next === current) errors.next = 'La nueva contraseña debe ser distinta de la actual'
  if (!confirm) errors.confirm = 'Repetí la nueva contraseña'
  else if (next && confirm !== next) errors.confirm = 'Las contraseñas no coinciden'
  return errors
}
