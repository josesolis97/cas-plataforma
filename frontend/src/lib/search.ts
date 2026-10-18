/** Texto comparable: sin tildes, en minúsculas y sin espacios en los bordes */
export const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
