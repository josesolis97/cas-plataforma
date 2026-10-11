/**
 * Pasa un celular a formato internacional (+5491123456789), que es el que usa WhatsApp.
 * Sin prefijo se asume Argentina; devuelve null si no parece un número válido.
 */
export function normalizePhone(input: string): string | null {
  let digits = input.replace(/\D/g, '')
  if (!input.trim().startsWith('+')) {
    digits = digits.replace(/^00/, '')
    if (!digits.startsWith('54') || digits.length <= 11) digits = '54' + withoutLocal15(digits.replace(/^0/, ''))
  }
  // Argentina: los celulares llevan un 9 después del 54
  if (digits.startsWith('54') && !digits.startsWith('549') && digits.length === 12) {
    digits = '549' + digits.slice(2)
  }
  return /^\d{10,15}$/.test(digits) ? '+' + digits : null
}

/** Formato nacional con 15 (11 15 2345-6789 o 351 15 234-5678): el 15 no va en el internacional */
function withoutLocal15(national: string) {
  if (national.length !== 12) return national
  for (const area of national.startsWith('11') ? [2] : [3, 4]) {
    if (national.slice(area, area + 2) === '15') return national.slice(0, area) + national.slice(area + 2)
  }
  return national
}
