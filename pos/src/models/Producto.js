import mongoose, { modeloNegocio } from '../mongoose.js';
import { invalidarCatalogo } from '../tienda/cache.js';

const opcionSchema = new mongoose.Schema({ etiqueta: String, precioExtra: { type: Number, default: 0 }, color: String }, { _id: false });
const grupoSchema = new mongoose.Schema({ etiqueta: String, obligatorio: { type: Boolean, default: true }, opciones: [opcionSchema] }, { _id: false });
/** Ids de los archivos en GridFS (ver tienda/archivos.js): la foto grande y su miniatura. */
const imagenSchema = new mongoose.Schema({ detalle: String, miniatura: String }, { _id: false });

const schema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  nombre: String,
  codigo: String,
  categoria: String,
  precio: Number,
  costo: Number,
  stock: Number,
  stockMinimo: Number,
  estado: { type: String, default: 'Activo' },
  esGranel: { type: Boolean, default: false },
  proveedorId: Number,

  // --- Tienda en línea (todo opcional: los productos anteriores funcionan sin estos campos) ---
  visibleEnTienda: { type: Boolean, default: true },
  destacado: { type: Boolean, default: false },
  descripcion: String,
  etiqueta: { type: String, enum: ['', 'Nuevo', 'Oferta', 'Más vendido'] },
  /** Se muestra tachado junto al precio. */
  precioAnterior: Number,
  imagenes: { type: [imagenSchema], default: undefined },
  /** Solo distingue kg de m en los productos a granel; el resto se vende por pieza. */
  unidadVenta: { type: String, enum: ['pieza', 'kg', 'm'] },
  /** De cuánto en cuánto se pide en la tienda (0.5 kg por omisión a granel, 1 por pieza). */
  pasoVenta: Number,
  opciones: { type: [grupoSchema], default: undefined },
  requiereReceta: { type: Boolean, default: false },
  permitirBajoPedido: { type: Boolean, default: false },
});

// Cualquier cambio de productos o existencias (caja, surtido, tienda…) renueva el catálogo público.
schema.post(['save', 'insertMany', 'updateOne', 'updateMany', 'findOneAndUpdate', 'findOneAndDelete', 'deleteOne', 'deleteMany'], () => invalidarCatalogo());

export const Producto = modeloNegocio('Producto', schema);
