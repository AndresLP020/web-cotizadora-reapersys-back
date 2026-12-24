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
    /** Última vez que el negocio publicó su apariencia desde el panel (paso "Elige el estilo de tu tienda"). */
    aparienciaEn: Date,
  },
  { timestamps: true, minimize: false }
);

export const ConfigTienda = modeloNegocio('ConfigTienda', schema);
