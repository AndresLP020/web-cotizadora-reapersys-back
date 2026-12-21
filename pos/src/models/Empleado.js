import mongoose, { modeloNegocio } from '../mongoose.js';
const schema = new mongoose.Schema({
  id: { type: Number, required: true, unique: true },
  nombre: String,
  sueldo: Number,
  puesto: String,
});
export const Empleado = modeloNegocio('Empleado', schema);
