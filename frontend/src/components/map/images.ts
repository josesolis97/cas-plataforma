import type { Map as MLMap } from 'maplibre-gl'
import { CATEGORIES, categoryImage, type Category } from '@/lib/categories'

export const ARROW_IMAGE = 'unit-arrow'
export const DIRECTION_IMAGE = 'unit-direction'

const PIXEL_RATIO = 2
/** Tamaño en px de pantalla del ícono de categoría y del anillo de rumbo */
const ICON_PX = 18
export const DIRECTION_PX = 54

/** Flecha apuntando al norte, como imagen SDF para poder colorearla con icon-color */
function drawArrow(size: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  const s = size / 24
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.moveTo(12 * s, 3 * s)
  ctx.lineTo(19 * s, 20 * s)
  ctx.lineTo(12 * s, 16 * s)
  ctx.lineTo(5 * s, 20 * s)
  ctx.closePath()
  ctx.fill()
  return ctx.getImageData(0, 0, size, size)
}

/**
 * Triángulo pequeño en el borde superior de un cuadrado transparente. Rotado con icon-rotate,
 * queda "orbitando" el círculo de la unidad e indica hacia dónde va.
 */
function drawDirection(size: number) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  const c = size / 2
  // Punta en el borde; la base queda fuera del círculo de la unidad (radio ~16 px de 54)
  const tip = size * 0.03
  const base = size * 0.17
  ctx.fillStyle = '#fff'
  ctx.beginPath()
  ctx.moveTo(c, tip)
  ctx.lineTo(c + size * 0.11, base)
  ctx.lineTo(c - size * 0.11, base)
  ctx.closePath()
  ctx.fill()
  return ctx.getImageData(0, 0, size, size)
}

/** Rasteriza un SVG de Material Symbols en blanco */
async function rasterizeSvg(url: string, size: number) {
  const text = await (await fetch(url)).text()
  const white = text.replace('<svg ', '<svg fill="#ffffff" ')
  const img = new Image(size, size)
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(white)}`
  await img.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0, size, size)
  return ctx.getImageData(0, 0, size, size)
}

let categoryImages: Promise<[Category, ImageData][]> | null = null

/** Carga (una sola vez) los íconos de todas las categorías */
function loadCategoryImages() {
  categoryImages ??= Promise.all(
    (Object.keys(CATEGORIES) as Category[]).map(
      async (c) => [c, await rasterizeSvg(CATEGORIES[c].icon, ICON_PX * PIXEL_RATIO)] as [Category, ImageData],
    ),
  )
  return categoryImages
}

/** Agrega al estilo actual todas las imágenes que usan las capas. Hay que llamarla en cada style.load. */
export async function addMapImages(map: MLMap) {
  const add = (id: string, data: ImageData, sdf = false) => {
    if (!map.hasImage(id)) map.addImage(id, data, { sdf, pixelRatio: PIXEL_RATIO })
  }
  add(ARROW_IMAGE, drawArrow(48), true)
  add(DIRECTION_IMAGE, drawDirection(DIRECTION_PX * PIXEL_RATIO), true)
  try {
    for (const [c, data] of await loadCategoryImages()) add(categoryImage(c), data)
  } catch (e) {
    // Sin íconos de categoría el mapa sigue funcionando con los círculos de color
    console.warn('No se pudieron cargar los íconos de categoría', e)
  }
}
