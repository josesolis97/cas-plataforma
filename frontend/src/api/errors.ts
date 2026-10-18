/** Contexto del pedido fallido: el 400 de Traccar es ambiguo (permiso denegado o datos inválidos) */
export interface ErrorContext {
  /** POST, PUT o DELETE */
  write?: boolean
  /** Escritura sobre /api/permissions: Traccar responde 400 cuando el usuario no puede vincular */
  permissions?: boolean
}

/** Mensajes en español, sin nombrar al proveedor ni mostrar el cuerpo de la respuesta */
export function errorMessage(status: number, ctx: ErrorContext = {}): string {
  if (status === 400 && ctx.write) {
    return ctx.permissions
      ? 'No tenés permiso para hacer este cambio.'
      : 'No se pudo guardar. Puede que no tengas permiso para este cambio o que los datos no sean válidos.'
  }
  if (status === 401) return 'Tu sesión expiró. Iniciá sesión de nuevo.'
  if (status === 403) return 'No tenés permiso para realizar esta acción.'
  if (status === 404) return 'Este elemento ya no existe. Actualizá la pantalla.'
  if (status >= 400 && status < 500) return 'Los datos no son válidos. Revisalos e intentá de nuevo.'
  return 'No pudimos completar la acción. Intentá de nuevo más tarde.'
}
