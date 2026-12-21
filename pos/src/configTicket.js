import { ConfigTicket } from './models/ConfigTicket.js';

/** Devuelve la configuración del ticket; si no existe, la crea (sin logos: cada negocio sube los suyos). */
export async function obtenerConfigTicket() {
  const existente = await ConfigTicket.findOne({ clave: 'ticket' }).lean();
  if (existente) return existente;
  try {
    await ConfigTicket.create({ clave: 'ticket', anchoPapel: 80, mostrarLogo: false });
  } catch (err) {
    if (err.code !== 11000) throw err; // Otra petición la creó al mismo tiempo.
  }
  return ConfigTicket.findOne({ clave: 'ticket' }).lean();
}

export function aRespuesta(c) {
  return {
    anchoPapel: c.anchoPapel === 58 ? 58 : 80,
    mostrarLogo: Boolean(c.mostrarLogo),
    ticketLogo58: c.ticketLogo58 || '',
    ticketLogo80: c.ticketLogo80 || '',
  };
}
