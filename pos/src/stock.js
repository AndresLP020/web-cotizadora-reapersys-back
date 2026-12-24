import { Producto } from './models/Producto.js';
import { HttpError } from './utils.js';

const redondearCantidad = (n) => Math.round(Number(n) * 1000) / 1000;

/**
 * Aplica cambios de inventario { productoId: delta } (delta negativo = sale del inventario).
 * Cada descuento es atómico y solo ocurre si hay stock suficiente; si alguno falla
 * se revierten los que ya se aplicaron.
 */
export async function aplicarStock(deltas, nombres = {}) {
  const aplicados = [];
  try {
    for (const [idStr, delta] of Object.entries(deltas)) {
      const id = Number(idStr);
      const d = redondearCantidad(delta);
      if (!d) continue;
      if (d < 0) {
        const ok = await Producto.findOneAndUpdate({ id, stock: { $gte: -d } }, { $inc: { stock: d } });
        if (!ok) {
          const prod = await Producto.findOne({ id }).lean();
          const nombre = prod?.nombre || nombres[id] || `#${id}`;
          if (!prod) throw new HttpError(400, `El producto "${nombre}" ya no existe`);
          throw new HttpError(400, `No hay stock suficiente para "${nombre}". Disponible: ${prod.stock ?? 0}, solicitado: ${-d}`);
        }
      } else {
        await Producto.updateOne({ id }, { $inc: { stock: d } });
      }
      aplicados.push([id, d]);
    }
  } catch (err) {
    for (const [id, d] of aplicados.reverse()) {
      await Producto.updateOne({ id }, { $inc: { stock: -d } }).catch((e) => console.error('No se pudo revertir stock', id, e));
    }
    throw err;
  }
  return aplicados;
}

export async function revertirStock(aplicados) {
  for (const [id, d] of aplicados) {
    await Producto.updateOne({ id }, { $inc: { stock: -d } }).catch((e) => console.error('No se pudo revertir stock', id, e));
  }
}
