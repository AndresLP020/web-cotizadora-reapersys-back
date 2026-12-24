import mongoose, { modeloNegocio } from '../mongoose.js';

/** Visitas y consultas por WhatsApp de la tienda, sumadas por día. No guarda nada de quien visita. */
const schema = new mongoose.Schema(
  {
    dia: { type: String, required: true },
    tipo: { type: String, enum: ['visita', 'consulta'], required: true },
    /** 0 en las visitas, que son de toda la tienda. */
    productoId: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
  },
  { versionKey: false, collection: 'tiendacontadores' }
);
schema.index({ dia: 1, tipo: 1, productoId: 1 }, { unique: true });

export const ContadorTienda = modeloNegocio('ContadorTienda', schema);
