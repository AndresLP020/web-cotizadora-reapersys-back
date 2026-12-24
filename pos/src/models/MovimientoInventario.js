import mongoose, { modeloNegocio } from '../mongoose.js';

/** Bitácora de los movimientos de inventario que origina la tienda en línea. */
const schema = new mongoose.Schema({
  fecha: { type: String, required: true },
  productoId: { type: Number, required: true },
  nombre: String,
  /** 'apartado' (sale al crear el pedido), 'venta' (el pedido se cobró; ya había salido) o 'liberado' (regresa al cancelar). */
  tipo: { type: String, enum: ['apartado', 'venta', 'liberado'], required: true },
  cantidad: Number,
  /** Cambio que tuvo la existencia. */
  delta: Number,
  origen: { type: String, default: 'tienda' },
  pedidoId: Number,
  ventaId: Number,
  usuario: String,
});
schema.index({ productoId: 1, fecha: -1 });
schema.index({ pedidoId: 1 });

export const MovimientoInventario = modeloNegocio('MovimientoInventario', schema);
