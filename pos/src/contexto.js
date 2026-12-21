import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Contexto de la petición actual del punto de venta: el negocio (inquilino) y su conexión a Mongo.
 * Se establece en app.js después de validar la sesión y se propaga a todo el código asíncrono
 * que se ejecuta dentro de la petición.
 */
const almacen = new AsyncLocalStorage();

/** Ejecuta `fn` con el negocio indicado como contexto. */
export function ejecutarEnNegocio(contexto, fn) {
  return almacen.run(contexto, fn);
}

/** Contexto actual: `{ negocio, conexion }`. Lanza un error si se usa fuera de una petición de negocio. */
export function contextoActual() {
  const ctx = almacen.getStore();
  if (!ctx) throw new Error('Operación del punto de venta fuera del contexto de un negocio.');
  return ctx;
}
