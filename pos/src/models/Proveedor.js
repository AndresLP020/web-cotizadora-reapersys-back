import mongoose, { modeloNegocio } from '../mongoose.js';
const schema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  nombre: { type: String, required: true },
  telefono: String,
  email: String,
  direccion: String,
});
export const Proveedor = modeloNegocio('Proveedor', schema);
