// Las cámaras DualCam mandan el video en .h265 dentro de un contenedor propio que ningún navegador abre.
// El conversor del servidor deja al lado una copia .mp4 con el mismo nombre: es la que se muestra y se descarga.

const H265 = /\.h265$/i

/** Nombre del archivo que puede abrir el navegador */
export const playableFile = (file: string) => file.replace(H265, '.mp4')

/** El archivo necesita una copia convertida, que puede tardar un par de minutos en aparecer */
export const needsConversion = (file: string) => H265.test(file)
