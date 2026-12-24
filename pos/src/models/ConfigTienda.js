import mongoose, { modeloNegocio } from '../mongoose.js';

/**
 * Configuración de la tienda en línea (un documento por negocio). `borrador` es lo que edita el panel;
 * la tienda pública solo lee `publicada`. La forma de ambos la define tienda/config.js.
 */
const schema = new mongoose.Schema(
  {
    clave: { type: String, default: 'tienda', unique: true },
    borrador: { type: mongoose.Schema.Types.Mixed, default: null },
    publicada: { type: mongoose.Schema.Types.Mixed, default: null },
    publicadaEn: Date,
  },
  { timestamps: true, minimize: false }
);

export const ConfigTienda = modeloNegocio('ConfigTienda', schema);
