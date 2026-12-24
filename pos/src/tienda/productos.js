import { HttpError, numero, redondear2, texto } from '../utils.js';

const ID_ARCHIVO = /^[a-f0-9]{24}$/;
const MAX_IMAGENES = 8;
export const ETIQUETAS = ['Nuevo', 'Oferta', 'Más vendido'];

export const unidadDe = (p) => (p.esGranel ? (p.unidadVenta === 'm' ? 'm' : 'kg') : 'pieza');
export const pasoDe = (p) => (p.esGranel ? (p.pasoVenta > 0 ? p.pasoVenta : 0.5) : 1);

function normalizarOpciones(valor) {
  if (!Array.isArray(valor)) throw new HttpError(400, 'Las opciones del producto no son válidas');
  if (valor.length > 5) throw new HttpError(400, 'Un producto puede tener hasta 5 grupos de opciones');
  const grupos = valor.map((g) => {
    const etiqueta = texto(g?.etiqueta, 40);
    if (!etiqueta) throw new HttpError(400, 'Cada grupo de opciones necesita un nombre (por ejemplo, Talla)');
    if (!Array.isArray(g.opciones) || g.opciones.length === 0) throw new HttpError(400, `Agrega al menos una opción a "${etiqueta}"`);
    if (g.opciones.length > 40) throw new HttpError(400, `"${etiqueta}" tiene demasiadas opciones`);
    const opciones = g.opciones.map((o) => {
      const nombre = texto(o?.etiqueta, 40);
      if (!nombre) throw new HttpError(400, `Hay una opción sin nombre en "${etiqueta}"`);
      const precioExtra = redondear2(numero(o.precioExtra ?? 0, NaN));
      if (!Number.isFinite(precioExtra) || precioExtra < 0) throw new HttpError(400, `El precio extra de "${nombre}" no es válido`);
      const color = texto(o.color, 7);
      if (color && !/^#[0-9a-fA-F]{6}$/.test(color)) throw new HttpError(400, `El color de "${nombre}" no es válido`);
      return { etiqueta: nombre, precioExtra, ...(color ? { color } : {}) };
    });
    if (new Set(opciones.map((o) => o.etiqueta)).size !== opciones.length) throw new HttpError(400, `Hay opciones repetidas en "${etiqueta}"`);
    return { etiqueta, obligatorio: g.obligatorio !== false, opciones };
  });
  if (new Set(grupos.map((g) => g.etiqueta)).size !== grupos.length) throw new HttpError(400, 'Hay grupos de opciones repetidos');
  return grupos;
}

function normalizarImagenes(valor) {
  if (!Array.isArray(valor)) throw new HttpError(400, 'Las imágenes del producto no son válidas');
  if (valor.length > MAX_IMAGENES) throw new HttpError(400, `Un producto puede tener hasta ${MAX_IMAGENES} imágenes`);
  return valor.map((i) => {
    if (!ID_ARCHIVO.test(String(i?.detalle)) || !ID_ARCHIVO.test(String(i?.miniatura))) throw new HttpError(400, 'Hay una imagen que no se subió bien; quítala y vuelve a subirla');
    return { detalle: String(i.detalle), miniatura: String(i.miniatura) };
  });
}

/** Campos de tienda presentes en la petición, ya validados. Los ausentes no se tocan. */
export function camposTienda(b) {
  const set = {};
  if (b.visibleEnTienda !== undefined) set.visibleEnTienda = b.visibleEnTienda !== false;
  for (const k of ['destacado', 'requiereReceta', 'permitirBajoPedido']) if (b[k] !== undefined) set[k] = b[k] === true;
  if (b.descripcion !== undefined) set.descripcion = texto(b.descripcion, 600);
  if (b.etiqueta !== undefined) {
    if (b.etiqueta && !ETIQUETAS.includes(b.etiqueta)) throw new HttpError(400, 'La etiqueta debe ser Nuevo, Oferta o Más vendido');
    set.etiqueta = b.etiqueta || '';
  }
  if (b.precioAnterior !== undefined) {
    const n = b.precioAnterior === null || b.precioAnterior === '' ? 0 : redondear2(numero(b.precioAnterior, NaN));
    if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new HttpError(400, 'El precio anterior no es válido');
    set.precioAnterior = n || null;
  }
  if (b.unidadVenta !== undefined) {
    if (!['pieza', 'kg', 'm'].includes(b.unidadVenta)) throw new HttpError(400, 'La unidad de venta debe ser pieza, kg o m');
    set.unidadVenta = b.unidadVenta;
  }
  if (b.pasoVenta !== undefined) {
    const paso = numero(b.pasoVenta, NaN);
    if (!Number.isFinite(paso) || paso < 0.05 || paso > 100) throw new HttpError(400, 'El incremento de venta debe estar entre 0.05 y 100');
    set.pasoVenta = Math.round(paso * 1000) / 1000;
  }
  if (b.opciones !== undefined) set.opciones = normalizarOpciones(b.opciones);
  if (b.imagenes !== undefined) set.imagenes = normalizarImagenes(b.imagenes);
  return set;
}

export const archivosDe = (imagenes) => (imagenes || []).flatMap((i) => [i.detalle, i.miniatura]);
