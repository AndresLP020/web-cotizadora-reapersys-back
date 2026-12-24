import { contextoActual } from '../contexto.js';

/** Catálogo público de cada negocio en memoria. La vigencia corta cubre el caso de varios procesos. */
const VIGENCIA_MS = 15_000;
const porNegocio = new Map();

export function invalidarCatalogo() {
  porNegocio.delete(contextoActual().negocio.id);
}

export async function conCache(cargar) {
  const { id } = contextoActual().negocio;
  const actual = porNegocio.get(id);
  if (actual && actual.vence > Date.now()) return actual.valor;
  const valor = cargar();
  const entrada = { valor, vence: Date.now() + VIGENCIA_MS };
  porNegocio.set(id, entrada);
  try {
    return await valor;
  } catch (err) {
    if (porNegocio.get(id) === entrada) porNegocio.delete(id);
    throw err;
  }
}
