import mongoose, { modeloNegocio } from './mongoose.js';
import { contextoActual } from './contexto.js';

/**
 * Conexión base del punto de venta. Usa una instancia de mongoose propia (ver mongoose.js).
 *
 * - POS_MONGODB_URI: URI propia del POS (p. ej. la base que ya usaba el POS en Atlas). Opcional.
 * - Sin ella se reutiliza MONGODB_URI de la API.
 * - POS_MONGODB_DB_NAME: base del POS original (un solo negocio). Al migrar a multi-negocio, sus datos
 *   pasan a ser los del negocio inicial. Por defecto "pos" (o la indicada en POS_MONGODB_URI).
 * Cada negocio nuevo tiene su propia base (pos_<identificador>) en el mismo servidor.
 */
export async function conectarMongo() {
  const uriPropia = process.env.POS_MONGODB_URI?.trim();
  const uri = uriPropia || process.env.MONGODB_URI?.trim();
  if (!uri) throw new Error('Falta MONGODB_URI (o POS_MONGODB_URI) para el punto de venta.');
  // Con URI propia se respeta la base indicada en ella, salvo que se defina POS_MONGODB_DB_NAME.
  const dbName = process.env.POS_MONGODB_DB_NAME?.trim() || (uriPropia ? undefined : 'pos');

  if (mongoose.connection.readyState === 1) return;
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, ...(dbName ? { dbName } : {}) });
}

/** Base de datos de un negocio (las conexiones comparten el mismo cliente y se reutilizan). */
export function conexionDeBase(dbName) {
  return mongoose.connection.useDb(dbName, { useCache: true });
}

const Contador = modeloNegocio(
  'Contador',
  new mongoose.Schema({ _id: String, seq: { type: Number, default: 0 } }, { versionKey: false, collection: 'contadores' })
);
const contadoresIniciados = new Set();

/**
 * Siguiente id numérico para un modelo del negocio actual. Usa un contador atómico ($inc) para que dos
 * peticiones simultáneas nunca reciban el mismo id. La primera vez se sincroniza
 * con el id más alto existente en la colección.
 */
export async function getNextId(Model) {
  const nombre = Model.modelName;
  const clave = `${contextoActual().conexion.name}:${nombre}`;
  if (!contadoresIniciados.has(clave)) {
    const last = await Model.findOne().sort({ id: -1 }).select('id').lean();
    try {
      await Contador.updateOne({ _id: nombre }, { $max: { seq: last?.id ?? 0 } }, { upsert: true });
    } catch (err) {
      if (err.code !== 11000) throw err;
      await Contador.updateOne({ _id: nombre }, { $max: { seq: last?.id ?? 0 } });
    }
    contadoresIniciados.add(clave);
  }
  const doc = await Contador.findOneAndUpdate({ _id: nombre }, { $inc: { seq: 1 } }, { returnDocument: 'after', upsert: true });
  return doc.seq;
}
