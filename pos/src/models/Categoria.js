import mongoose, { modeloNegocio } from '../mongoose.js';
const schema = new mongoose.Schema({ nombre: { type: String, required: true, unique: true } });
export const Categoria = modeloNegocio('Categoria', schema);
