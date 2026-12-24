import { getNextId } from '../db.js';
import { Producto } from '../models/Producto.js';
import { HttpError, numero, redondear2, texto } from '../utils.js';
import { borrarArchivos, PUBLICOS } from './archivos.js';
import { urlImagen } from './catalogo.js';
import { asegurarCategoria } from './categorias.js';
import { archivosDe, camposTienda, ETIQUETAS } from './productos.js';

/**
 * Productos vistos desde el panel de la Tienda virtual. Usa la misma colección que el POS (si el negocio cambia a
 * Combinada conserva su catálogo), pero nunca lee ni devuelve existencias, costos o proveedores.
 */
const CAMPOS = '-_id id nombre descripcion categoria precio precioAnterior etiqueta visibleEnTienda estado destacado imagenes opciones';
const MAX_FOTOS = 6;
const TALLA = 'Talla';
const COLOR = 'Color';
export const MAX_FILAS_IMPORTAR = 100;

const etiquetasDe = (opciones, grupo) => (opciones || []).find((g) => g.etiqueta === grupo)?.opciones ?? [];

function vista(p) {
  return {
    id: p.id,
    nombre: p.nombre,
    descripcion: p.descripcion || '',
    categoria: p.categoria || 'General',
    precio: p.precio ?? 0,
    precioAnterior: p.precioAnterior || null,
    etiqueta: p.etiqueta || '',
    visible: p.visibleEnTienda !== false && p.estado !== 'Inactivo',
    destacado: p.destacado === true,
    imagenes: (p.imagenes || []).map((i) => ({ detalle: i.detalle, miniatura: i.miniatura, url: urlImagen(i.miniatura) })),
    tallas: etiquetasDe(p.opciones, TALLA).map((o) => o.etiqueta),
    colores: etiquetasDe(p.opciones, COLOR).map((o) => ({ nombre: o.etiqueta, hex: o.color || '#CCCCCC' })),
  };
}

export async function listarProductos() {
  return (await Producto.find().select(CAMPOS).sort({ destacado: -1, id: 1 }).lean()).map(vista);
}

const lista = (valor, campo) => {
  if (!Array.isArray(valor)) throw new HttpError(400, `${campo} no son válidos`);
  return valor;
};

/** Reemplaza solo los grupos Talla y Color; conserva los demás y el precio extra que ya tuviera cada opción. */
function opcionesCon(actuales, { tallas, colores }) {
  const grupos = [...(actuales || [])];
  const poner = (etiqueta, valores) => {
    if (!valores) return;
    const antes = grupos.findIndex((g) => g.etiqueta === etiqueta);
    const previas = antes >= 0 ? grupos[antes].opciones : [];
    const grupo = {
      etiqueta,
      obligatorio: antes >= 0 ? grupos[antes].obligatorio !== false : true,
      opciones: valores.map((v) => ({ ...v, precioExtra: previas.find((o) => o.etiqueta === v.etiqueta)?.precioExtra ?? 0 })),
    };
    if (antes >= 0) grupos.splice(antes, 1, ...(valores.length ? [grupo] : []));
    else if (valores.length) grupos.push(grupo);
  };
  poner(TALLA, tallas && lista(tallas, 'Las tallas').map((t) => ({ etiqueta: texto(t, 40) })));
  poner(COLOR, colores && lista(colores, 'Los colores').map((c) => ({ etiqueta: texto(c?.nombre, 40), color: c?.hex })));
  return grupos;
}

const precioDe = (valor) => {
  const n = valor === '' || valor == null ? NaN : redondear2(numero(valor, NaN));
  if (!Number.isFinite(n) || n < 0 || n > 10_000_000) throw new HttpError(400, 'Escribe un precio válido.');
  return n;
};

/** Valida lo que manda el panel. Solo toma los campos conocidos: cualquier otro (existencia, costo…) se ignora. */
function limpiar(entrada, actual) {
  const b = entrada && typeof entrada === 'object' ? entrada : {};
  const set = {};
  if (b.nombre !== undefined || !actual) {
    set.nombre = texto(b.nombre, 200);
    if (!set.nombre) throw new HttpError(400, 'Escribe el nombre del producto.');
  }
  if (b.precio !== undefined || !actual) set.precio = precioDe(b.precio);
  if (b.imagenes !== undefined && lista(b.imagenes, 'Las fotos').length > Math.max(MAX_FOTOS, actual?.imagenes?.length ?? 0)) {
    throw new HttpError(400, `Cada producto puede tener hasta ${MAX_FOTOS} fotos.`);
  }
  const opciones = b.tallas !== undefined || b.colores !== undefined ? opcionesCon(actual?.opciones, b) : undefined;
  Object.assign(set, camposTienda({
    descripcion: b.descripcion,
    etiqueta: b.etiqueta,
    precioAnterior: b.precioAnterior,
    imagenes: b.imagenes,
    destacado: b.destacado,
    visibleEnTienda: b.visible,
    opciones,
  }));
  // Un producto dado de baja en el POS vuelve a mostrarse solo si aquí se pide.
  if (b.visible === true) set.estado = 'Activo';
  const precio = set.precio ?? actual?.precio ?? 0;
  const anterior = set.precioAnterior !== undefined ? set.precioAnterior : actual?.precioAnterior;
  if (anterior && anterior <= precio && (set.precio !== undefined || set.precioAnterior !== undefined)) {
    throw new HttpError(400, 'El precio anterior debe ser mayor que el precio actual.');
  }
  return set;
}

export async function crearProducto(entrada) {
  const set = limpiar(entrada, null);
  const categoria = await asegurarCategoria(entrada.categoria);
  const id = await getNextId(Producto);
  const nuevo = await Producto.create({ id, codigo: String(id).padStart(10, '0'), categoria, costo: 0, stock: 0, stockMinimo: 0, estado: 'Activo', ...set });
  return vista(nuevo.toObject());
}

export async function actualizarProducto(id, entrada) {
  const actual = await Producto.findOne({ id: Number(id) }).select(CAMPOS).lean();
  if (!actual) throw new HttpError(404, 'Este producto ya no existe.');
  const set = limpiar(entrada, actual);
  if (entrada?.categoria !== undefined) set.categoria = await asegurarCategoria(entrada.categoria);
  const doc = await Producto.findOneAndUpdate({ id: actual.id }, { $set: set }, { returnDocument: 'after' }).select(CAMPOS).lean();
  if (!doc) throw new HttpError(404, 'Este producto ya no existe.');
  if (set.imagenes) {
    const quedan = new Set(archivosDe(set.imagenes));
    await borrarArchivos(PUBLICOS, archivosDe(actual.imagenes).filter((i) => !quedan.has(i)));
  }
  return vista(doc);
}

export async function eliminarProducto(id) {
  const borrado = await Producto.findOneAndDelete({ id: Number(id) }).lean();
  if (!borrado) throw new HttpError(404, 'Este producto ya no existe.');
  await borrarArchivos(PUBLICOS, archivosDe(borrado.imagenes));
}

const minusculas = (s) => String(s ?? '').trim().toLowerCase();

/**
 * Alta de productos desde una hoja de cálculo. Cada fila se valida por separado: las correctas se guardan y de las
 * demás se devuelve el motivo. Un producto con el mismo nombre se actualiza en vez de duplicarse.
 */
export async function importarProductos(filas) {
  if (!Array.isArray(filas) || filas.length === 0) throw new HttpError(400, 'El archivo no tiene productos.');
  if (filas.length > MAX_FILAS_IMPORTAR) throw new HttpError(400, `Envía hasta ${MAX_FILAS_IMPORTAR} productos a la vez.`);
  const existentes = new Map((await Producto.find().select('-_id id nombre').lean()).map((p) => [minusculas(p.nombre), p.id]));
  const r = { creados: 0, actualizados: 0, errores: [] };
  for (const [i, f] of filas.entries()) {
    try {
      const etiqueta = minusculas(f?.etiqueta);
      const conocida = ETIQUETAS.find((e) => minusculas(e) === etiqueta);
      if (etiqueta && etiqueta !== 'ninguna' && !conocida) throw new HttpError(400, 'La etiqueta debe ser Nuevo, Oferta o Más vendido');
      const datos = { ...f, ...(f?.etiqueta !== undefined ? { etiqueta: conocida ?? '' } : {}), imagenes: undefined };
      const id = existentes.get(minusculas(datos.nombre));
      if (id) await actualizarProducto(id, datos);
      else existentes.set(minusculas(datos.nombre), (await crearProducto(datos)).id);
      r[id ? 'actualizados' : 'creados'] += 1;
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      r.errores.push({ fila: i, error: err.message });
    }
  }
  return r;
}
