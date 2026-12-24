import { Categoria } from '../models/Categoria.js';
import { Producto } from '../models/Producto.js';
import { HttpError, texto } from '../utils.js';

const SIN_CATEGORIA = 'General';
const escaparRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Los productos sin categoría se muestran en "General". */
const productosDe = (nombre) => ({ categoria: nombre === SIN_CATEGORIA ? { $in: [nombre, '', null] } : nombre });

/** Categorías con su número de productos, en el orden de las pestañas de la tienda. */
export async function listarCategorias() {
  const [docs, grupos] = await Promise.all([
    Categoria.find().lean(),
    Producto.aggregate([{ $group: { _id: { $ifNull: ['$categoria', ''] }, total: { $sum: 1 } } }]),
  ]);
  const todas = new Map(docs.map((c) => [c.nombre, { nombre: c.nombre, orden: c.orden ?? Infinity, productos: 0 }]));
  for (const g of grupos) {
    const nombre = g._id || SIN_CATEGORIA;
    const c = todas.get(nombre) ?? { nombre, orden: Infinity, productos: 0 };
    todas.set(nombre, { ...c, productos: c.productos + g.total });
  }
  return [...todas.values()]
    .sort((a, b) => (a.orden === b.orden ? a.nombre.localeCompare(b.nombre, 'es') : a.orden - b.orden))
    .map(({ nombre, productos }) => ({ nombre, productos }));
}

function validar(valor) {
  const nombre = texto(valor, 80);
  if (!nombre) throw new HttpError(400, 'Escribe el nombre de la categoría.');
  return nombre;
}

/** Nombre ya registrado que solo cambia en mayúsculas ("tenis" y "Tenis" son la misma pestaña). */
async function existente(nombre) {
  const igual = new RegExp(`^${escaparRegex(nombre)}$`, 'i');
  const doc = await Categoria.findOne({ nombre: igual }).lean();
  return doc?.nombre ?? (await Producto.findOne({ categoria: igual }).select('categoria').lean())?.categoria ?? null;
}

const registrar = (nombre) => Categoria.updateOne({ nombre }, { $setOnInsert: { nombre } }, { upsert: true });

/** Categoría con la que se guarda un producto; si es nueva, se da de alta. */
export async function asegurarCategoria(valor) {
  const pedida = texto(valor, 80) || SIN_CATEGORIA;
  const nombre = (await existente(pedida)) ?? pedida;
  await registrar(nombre);
  return nombre;
}

export async function crearCategoria(valor) {
  const nombre = validar(valor);
  if (await existente(nombre)) throw new HttpError(409, 'Ya existe una categoría con ese nombre.');
  await registrar(nombre);
}

async function exigir(nombre) {
  const c = (await listarCategorias()).find((x) => x.nombre === nombre);
  if (!c) throw new HttpError(404, 'Esa categoría ya no existe.');
  return c;
}

export async function renombrarCategoria(actual, valor) {
  const nombre = validar(valor);
  await exigir(actual);
  if (nombre === actual) return;
  const otra = await existente(nombre);
  if (otra && otra !== actual) throw new HttpError(409, 'Ya existe una categoría con ese nombre.');
  await Categoria.updateOne({ nombre: actual }, { $set: { nombre } }, { upsert: true });
  await Producto.updateMany(productosDe(actual), { $set: { categoria: nombre } });
}

export async function eliminarCategoria(nombre) {
  const c = await exigir(nombre);
  if (c.productos > 0) throw new HttpError(409, `"${nombre}" tiene ${c.productos} producto(s). Cámbialos de categoría antes de eliminarla.`);
  await Categoria.deleteOne({ nombre });
}

/** `nombres`: las categorías en el orden en que deben salir. Las que falten quedan al final. */
export async function ordenarCategorias(nombres) {
  if (!Array.isArray(nombres)) throw new HttpError(400, 'El orden de las categorías no es válido.');
  const pedidas = new Set(nombres.map(String));
  const actuales = (await listarCategorias()).map((c) => c.nombre);
  const orden = [...[...pedidas].filter((n) => actuales.includes(n)), ...actuales.filter((n) => !pedidas.has(n))];
  if (orden.length) await Categoria.bulkWrite(orden.map((nombre, i) => ({ updateOne: { filter: { nombre }, update: { $set: { orden: i } }, upsert: true } })));
}
