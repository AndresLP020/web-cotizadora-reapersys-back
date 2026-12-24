import { contextoActual } from '../contexto.js';
import { Categoria } from '../models/Categoria.js';
import { Producto } from '../models/Producto.js';
import { conCache } from './cache.js';
import { pasoDe, unidadDe } from './productos.js';

const sinAcentos = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Productos que se pueden mostrar, en el orden de "Destacados", y el lugar de cada categoría. */
function cargarCatalogo() {
  return conCache(async () => {
    const categorias = await Categoria.find({ orden: { $ne: null } }).lean();
    const lista = await Producto.find({ visibleEnTienda: { $ne: false }, estado: { $ne: 'Inactivo' } })
      .select('-_id id nombre codigo categoria precio stock esGranel destacado descripcion etiqueta precioAnterior imagenes unidadVenta pasoVenta opciones requiereReceta permitirBajoPedido')
      .sort({ destacado: -1, id: 1 })
      .lean();
    return {
      orden: new Map(categorias.map((c) => [c.nombre, c.orden])),
      productos: lista.map((p) => ({ ...p, categoria: p.categoria || 'General', busqueda: sinAcentos(`${p.nombre} ${p.categoria} ${p.descripcion ?? ''} ${p.codigo ?? ''}`) })),
    };
  });
}
const cargarProductos = async () => (await cargarCatalogo()).productos;

export const urlImagen = (id) => `/public/images/${contextoActual().negocio.id}/${id}`;
const existenciaDe = (p) => Math.max(0, Number(p.stock) || 0);
/** Se puede pedir al menos un paso, o el negocio acepta pedidos sin existencia. */
export const sePuedePedir = (p) => existenciaDe(p) >= pasoDe(p) || p.permitirBajoPedido === true;

/** Solo datos públicos: nunca costo, proveedor, código ni existencia mínima. */
export function productoPublico(p, { precios, existencias }) {
  const opciones = (p.opciones || []).map((g) => ({
    etiqueta: g.etiqueta,
    obligatorio: g.obligatorio !== false,
    opciones: g.opciones.map((o) => ({ etiqueta: o.etiqueta, ...(o.color ? { color: o.color } : {}), precioExtra: precios ? o.precioExtra || 0 : 0 })),
  }));
  return {
    id: p.id,
    nombre: p.nombre,
    categoria: p.categoria,
    descripcion: p.descripcion || '',
    precio: precios ? p.precio ?? 0 : null,
    // Solo cuenta como oferta si de verdad bajó.
    precioAnterior: precios && p.precioAnterior > (p.precio ?? 0) ? p.precioAnterior : null,
    etiqueta: p.etiqueta || '',
    precioVariable: precios && opciones.some((g) => g.opciones.some((o) => o.precioExtra > 0)),
    unidad: unidadDe(p),
    paso: pasoDe(p),
    opciones,
    imagenes: (p.imagenes || []).map((i) => ({ detalle: urlImagen(i.detalle), miniatura: urlImagen(i.miniatura) })),
    destacado: p.destacado === true,
    requiereReceta: p.requiereReceta === true,
    bajoPedido: p.permitirBajoPedido === true,
    existencia: existencias ? existenciaDe(p) : null,
  };
}

export async function categoriasPublicas() {
  const { productos, orden } = await cargarCatalogo();
  const lugar = (c) => orden.get(c.nombre) ?? Infinity;
  const conteo = new Map();
  for (const p of productos) conteo.set(p.categoria, (conteo.get(p.categoria) || 0) + 1);
  return [...conteo].map(([nombre, total]) => ({ nombre, productos: total })).sort((a, b) => (lugar(a) === lugar(b) ? a.nombre.localeCompare(b.nombre, 'es') : lugar(a) - lugar(b)));
}

export async function buscarProductos(consulta, ver) {
  const palabras = sinAcentos(String(consulta.q ?? '').slice(0, 80)).split(/\s+/).filter(Boolean);
  const cat = String(consulta.cat ?? '');
  let lista = (await cargarProductos()).filter(
    (p) => (!cat || p.categoria === cat) && palabras.every((w) => p.busqueda.includes(w)) && (consulta.available !== '1' || !ver.existencias || existenciaDe(p) >= pasoDe(p))
  );
  // Sin precios visibles, ordenar por precio los revelaría.
  if (ver.precios && consulta.sort === 'asc') lista = [...lista].sort((a, b) => a.precio - b.precio);
  if (ver.precios && consulta.sort === 'desc') lista = [...lista].sort((a, b) => b.precio - a.precio);
  const porPagina = Math.min(48, Math.max(1, Math.trunc(Number(consulta.per)) || 12));
  const paginas = Math.max(1, Math.ceil(lista.length / porPagina));
  const pagina = Math.min(paginas, Math.max(1, Math.trunc(Number(consulta.page)) || 1));
  return {
    total: lista.length,
    pagina,
    paginas,
    productos: lista.slice((pagina - 1) * porPagina, pagina * porPagina).map((p) => productoPublico(p, ver)),
  };
}

export async function productoPorId(id, ver) {
  const p = (await cargarProductos()).find((x) => x.id === Number(id));
  return p ? productoPublico(p, ver) : null;
}

/** El elegido en la portada o, si ya no se muestra, el primero que se pueda pedir. */
export async function productoDePortada(id, ver) {
  const lista = await cargarProductos();
  const p = lista.find((x) => x.id === id) || lista.find(sePuedePedir) || lista[0];
  return p ? productoPublico(p, ver) : null;
}
