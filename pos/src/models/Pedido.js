import mongoose, { modeloNegocio } from '../mongoose.js';

const itemSchema = new mongoose.Schema(
  {
    id: Number,
    /** Incluye las opciones elegidas ("Vestido (Talla: M)") para que caja, ticket y venta las muestren. */
    nombre: String,
    precio: Number,
    cantidad: Number,
    costo: Number,
    // --- solo tienda en línea
    producto: String,
    opciones: { type: [new mongoose.Schema({ grupo: String, opcion: String, precioExtra: Number }, { _id: false })], default: undefined },
    unidad: String,
    /** Se vendió sin existencia: no se descontó del inventario y no debe regresar a él. */
    bajoPedido: Boolean,
    requiereReceta: Boolean,
  },
  { _id: false }
);

const archivoSchema = new mongoose.Schema(
  { archivoId: String, tipo: String, fecha: String, estado: { type: String, enum: ['pendiente', 'validado', 'rechazado'] }, motivo: String, envios: Number },
  { _id: false }
);

export const ESTADOS_TIENDA = ['recibido', 'confirmado', 'en_preparacion', 'en_camino', 'listo_para_recoger', 'entregado', 'cancelado'];

/** Datos propios de un pedido de la tienda en línea. `estado` (arriba) sigue llevando el cobro. */
const tiendaSchema = new mongoose.Schema(
  {
    estado: { type: String, enum: ESTADOS_TIENDA, default: 'recibido' },
    /** Token del enlace público de seguimiento. */
    token: String,
    telefono: String,
    entrega: { type: String, enum: ['domicilio', 'recoger'] },
    direccion: String,
    notas: String,
    metodoPago: { type: String, enum: ['transferencia', 'efectivo'] },
    subtotal: Number,
    envio: Number,
    comprobante: archivoSchema,
    requiereReceta: Boolean,
    receta: archivoSchema,
    historial: { type: [new mongoose.Schema({ estado: String, fecha: String, usuario: String }, { _id: false })], default: [] },
  },
  { _id: false }
);

/**
 * Pedido tomado en Ventas que el cliente paga en caja.
 * Flujo: 'por_pagar' → (caja cobra) 'pagado' → (quien lo tomó entrega) 'entregado'.
 * 'cancelado' solo desde 'por_pagar'. Los productos se apartan del inventario al crear el pedido.
 */
const schema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  fecha: { type: String, required: true },
  items: [itemSchema],
  total: Number,
  cliente: String,
  clienteId: Number,
  estado: { type: String, enum: ['por_pagar', 'pagado', 'entregado', 'cancelado'], default: 'por_pagar' },
  /** Quién tomó el pedido. */
  usuario: String,
  usuarioNombre: String,
  /** Quién cobró en caja. */
  cajero: String,
  cajeroNombre: String,
  fechaPago: String,
  /** Venta que se registró al cobrar. */
  ventaId: Number,
  /** Quién entregó la mercancía. */
  entregadoPor: String,
  entregadoPorNombre: String,
  fechaEntrega: String,
  fechaCancelacion: String,
  canceladoPor: String,
  /** Sin valor en los pedidos tomados en Ventas. */
  origen: { type: String, enum: ['tienda'] },
  tienda: tiendaSchema,
  /** Clave que manda el navegador del cliente: reintentar no crea dos pedidos. */
  clave: String,
});

schema.index({ estado: 1, id: -1 });
schema.index({ origen: 1, 'tienda.estado': 1, id: -1 });
schema.index({ clave: 1 }, { unique: true, sparse: true });

export const Pedido = modeloNegocio('Pedido', schema);
