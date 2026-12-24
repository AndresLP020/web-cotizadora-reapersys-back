import mongoose, { modeloNegocio } from '../mongoose.js';
import { invalidarCatalogo } from '../tienda/cache.js';

const schema = new mongoose.Schema({
  nombre: { type: String, required: true, unique: true },
  /** Lugar de la pestaña en la tienda. Sin valor se ordena por nombre, después de las que sí lo tienen. */
  orden: Number,
});

schema.post(['save', 'updateOne', 'deleteOne', 'bulkWrite'], () => invalidarCatalogo());

export const Categoria = modeloNegocio('Categoria', schema);
