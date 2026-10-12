export function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

/**
 * Converts a phone number to the `to` value expected by the WhatsApp Cloud API.
 *
 * Argentine mobiles are stored as +54 9 AREA NUMBER, but Meta registers them
 * as 54 AREA NUMBER (no 9), so the 9 is removed when `stripArgentineNine` is set.
 */
export function toWhatsAppNumber(phone: string, stripArgentineNine: boolean): string {
  const digits = digitsOnly(phone);
  if (stripArgentineNine && digits.startsWith("549") && digits.length === 13) {
    return "54" + digits.slice(3);
  }
  return digits;
}
