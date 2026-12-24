import { ContadorTienda } from '../models/ContadorTienda.js';
import { fechaLocalISO } from '../utils.js';

const DIAS = 7;
const DIA_MS = 86_400_000;

export async function contar(tipo, productoId = 0) {
  const filtro = { dia: fechaLocalISO(), tipo, productoId };
  const sumar = () => ContadorTienda.updateOne(filtro, { $inc: { total: 1 } }, { upsert: true });
  // Dos visitas a la vez pueden intentar crear el mismo día: la segunda ya lo encuentra.
  await sumar().catch((err) => (err.code === 11000 ? sumar() : Promise.reject(err)));
}

/** Totales de los últimos siete días, contando hoy. `consultas` va por producto. */
export async function resumenSemana() {
  const desde = fechaLocalISO(new Date(Date.now() - (DIAS - 1) * DIA_MS));
  const filas = await ContadorTienda.aggregate([
    { $match: { dia: { $gte: desde } } },
    { $group: { _id: { tipo: '$tipo', productoId: '$productoId' }, total: { $sum: '$total' } } },
  ]);
  const consultas = new Map(filas.filter((f) => f._id.tipo === 'consulta').map((f) => [f._id.productoId, f.total]));
  return { visitas: filas.find((f) => f._id.tipo === 'visita')?.total ?? 0, consultas };
}
