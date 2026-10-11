/** Nombre comercial de cada protocolo de Traccar; los que no están se muestran tal cual */
const PROTOCOL_BRANDS: Record<string, string> = {
  teltonika: 'Teltonika',
  gt06: 'Concox / GT06',
  gl200: 'Queclink',
  h02: 'Sinotrack / H02',
  gps103: 'Coban / TK103',
  tk103: 'TK103',
  huabao: 'JT808',
  meitrack: 'Meitrack',
  suntech: 'Suntech',
  ruptela: 'Ruptela',
  calamp: 'CalAmp',
  galileo: 'Galileosky',
  wialon: 'Wialon IPS',
  osmand: 'OsmAnd (app de celular)',
  watch: 'Reloj GPS',
  jt600: 'Jointech',
  castel: 'Castel',
  topflytech: 'Topflytech',
  startek: 'Startek',
  totem: 'Totem',
  xexun: 'Xexun',
}

const protocolBrand = (protocol: string) => PROTOCOL_BRANDS[protocol] ?? protocol

/** Tipo de GPS de la unidad según el protocolo con que reporta; null si todavía no reportó */
export const deviceType = (protocol: string | null | undefined) => (protocol ? protocolBrand(protocol) : null)

/** "Teltonika · FMB920": tipo de GPS y modelo, lo que se conozca; null si no hay ninguno */
export const deviceLabel = (protocol: string | null | undefined, model: string | null) =>
  [deviceType(protocol), model].filter(Boolean).join(' · ') || null
