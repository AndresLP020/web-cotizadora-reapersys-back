import { Mongoose } from 'mongoose';
import { contextoActual } from './contexto.js';

/**
 * Instancia de Mongoose exclusiva del punto de venta.
 *
 * La API de NestJS configura el singleton de mongoose con `sanitizeFilter` y `strictQuery` globales,
 * que neutralizarían los operadores ($regex, $not, $gte…) que el POS usa en sus filtros. Con una
 * instancia propia el POS conserva su comportamiento original y no altera la configuración de la API.
 */
const mongoose = new Mongoose();

export default mongoose;

/**
 * Declara un modelo cuyos datos viven en la base del negocio de la petición actual (multi-negocio).
 * Devuelve un proxy: `Producto.find()` usa el modelo compilado sobre la conexión del negocio en curso,
 * así las rutas no necesitan saber a qué negocio pertenecen los datos.
 */
export function modeloNegocio(nombre, schema) {
  const resolver = () => {
    const { conexion } = contextoActual();
    return conexion.models[nombre] || conexion.model(nombre, schema);
  };
  return new Proxy(function () {}, {
    get(_, prop) {
      if (prop === 'modelName') return nombre;
      if (prop === 'schema') return schema;
      const modelo = resolver();
      const valor = Reflect.get(modelo, prop, modelo);
      return typeof valor === 'function' ? valor.bind(modelo) : valor;
    },
    construct(_, args) {
      const Modelo = resolver();
      return new Modelo(...args);
    },
    apply(_, __, args) {
      return resolver()(...args);
    },
  });
}
