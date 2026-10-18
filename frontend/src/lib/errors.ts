/** Texto de error para mostrar en diálogos; usa el mensaje del Error o un genérico */
export const errorText = (e: unknown) => (e instanceof Error ? e.message : 'No pudimos completar la acción. Intentá de nuevo más tarde.')
