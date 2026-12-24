/**
 * API del punto de venta (Express). Se monta dentro de la API de NestJS en /api/pos
 * (ver src/pos/pos.bootstrap.ts del backend). Las rutas aquí son relativas a ese prefijo.
 */
import express from 'express';
import mongoose from './mongoose.js';

import { conectarMongo } from './db.js';
import { requireAdmin, requireAuth } from './auth.js';
import { contextoActual, ejecutarEnNegocio } from './contexto.js';
import { PERMISOS_PROPIETARIO, normalizarPermisos } from './permisos.js';
import * as plataforma from './plataforma.js';
import { buscarCuentaYNegocio, contextoDeNegocio, incluyeCaja, incluyeTienda, migrarTiendas, usaTienda } from './plataforma.js';
import productosRouter from './routes/productos.js';
import ventasRouter from './routes/ventas.js';
import categoriasRouter from './routes/categorias.js';
import clientesRouter from './routes/clientes.js';
import proveedoresRouter from './routes/proveedores.js';
import deudasRouter from './routes/deudas.js';
import gastosAdminRouter from './routes/gastosAdmin.js';
import empleadosRouter from './routes/empleados.js';
import nominasRouter from './routes/nominas.js';
import adelantosRouter from './routes/adelantos.js';
import devolucionesRouter from './routes/devoluciones.js';
import usuariosRouter from './routes/usuarios.js';
import { loginRouter, sesionRouter } from './routes/auth.js';
import cuentasProveedoresRouter from './routes/cuentasProveedores.js';
import lienzoCharroRouter from './routes/lienzoCharro.js';
import ticketsRouter from './routes/tickets.js';
import carrosRouter from './routes/carros.js';
import configTicketRouter from './routes/configTicket.js';
import pedidosRouter from './routes/pedidos.js';
import panelTiendaRouter from './routes/panelTienda.js';
import publicoRouter, { alCrearPedidoTienda } from './routes/publico.js';
import tiendaRouter from './routes/tienda.js';

/**
 * Crea la aplicación Express del POS. CORS, helmet y `trust proxy` los aplica la API principal
 * antes de llegar aquí (la sub-aplicación hereda la configuración de la principal).
 */
export function crearPosApp() {
  const app = express();
  // Los parámetros de la URL se leen como texto plano (evita que ?campo[$ne]=x se convierta en un operador de Mongo).
  app.set('query parser', 'simple');

  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  // Los logos del ticket viajan como data URL: límite propio, independiente del de NestJS.
  app.use(express.json({ limit: '200kb' }));

  app.get('/health', (_, res) => res.json({ ok: true, message: 'POS API' }));

  // Rutas públicas: el inicio de sesión y la tienda en línea de cada negocio.
  app.use('/auth', loginRouter);
  app.use('/public', publicoRouter);
  // Panel de la Tienda virtual: tiene su propia sesión, que no sirve en el POS (ni al revés).
  app.use('/tienda-admin/:slug', panelTiendaRouter);

  // A partir de aquí todo requiere sesión.
  app.use(requireAuth);

  // La cuenta y su negocio se revalidan en cada petición: si se elimina o desactiva la cuenta, cambian sus
  // permisos o se suspende el negocio, el cambio aplica de inmediato aunque haya una sesión abierta.
  // Después, la petición se ejecuta en la base de datos de su negocio.
  app.use(async (req, res, next) => {
    try {
      const { cuenta, negocio } = await buscarCuentaYNegocio(req.sesion.uid);
      if (!cuenta || !negocio || cuenta.activo === false || negocio.id !== req.sesion.neg) {
        return res.status(401).json({ error: 'Tu usuario ya no tiene acceso. Inicia sesión de nuevo.' });
      }
      if (negocio.estado !== 'activo') {
        return res.status(401).json({ error: 'El acceso de este negocio está suspendido. Contacta a tu proveedor.' });
      }
      if (!incluyeCaja(negocio)) return res.status(403).json(usaTienda(negocio));
      req.sesion.principal = cuenta.rol === 'propietario';
      req.sesion.permisos = req.sesion.principal ? PERMISOS_PROPIETARIO : normalizarPermisos(cuenta.permisos);
      const contexto = await contextoDeNegocio(negocio);
      ejecutarEnNegocio(contexto, () => next());
    } catch (err) {
      next(err);
    }
  });

  const conTienda = (req, res, next) => (incluyeTienda(contextoActual().negocio) ? next() : res.status(403).json({ error: 'Tu plan no incluye la tienda en línea' }));

  app.use('/auth', sesionRouter);
  app.use('/tienda', conTienda, requireAdmin, tiendaRouter);
  app.use('/productos', productosRouter);
  app.use('/ventas', ventasRouter);
  app.use('/pedidos', pedidosRouter);
  app.use('/categorias', categoriasRouter);
  app.use('/clientes', clientesRouter);
  app.use('/proveedores', proveedoresRouter);
  app.use('/carros', carrosRouter);
  app.use('/cuentas-proveedores', cuentasProveedoresRouter);

  // Apartados exclusivos del modo administrador.
  app.use('/deudas', requireAdmin, deudasRouter);
  app.use('/gastos-admin', requireAdmin, gastosAdminRouter);
  app.use('/empleados', requireAdmin, empleadosRouter);
  app.use('/nominas', requireAdmin, nominasRouter);
  app.use('/adelantos', requireAdmin, adelantosRouter);
  app.use('/devoluciones', requireAdmin, devolucionesRouter);
  app.use('/usuarios', requireAdmin, usuariosRouter);
  app.use('/lienzo-charro', requireAdmin, lienzoCharroRouter);
  app.use('/config-ticket', configTicketRouter);
  app.use('/tickets', ticketsRouter);

  app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'La petición es demasiado grande' });
    console.error('[pos]', err);
    res.status(500).json({ error: 'Error interno del servidor' });
  });

  return app;
}

/** Conecta el punto de venta a MongoDB. No crea negocios ni cuentas: se dan de alta desde el panel. */
export async function iniciarPos() {
  await conectarMongo();
  console.log('[pos] Conectado a MongoDB:', mongoose.connection.name);
  await migrarTiendas();
}

export async function detenerPos() {
  await mongoose.disconnect();
}

/** Administración de negocios y cuentas, usada por el panel de la cotizadora (NestJS). */
export { alCrearPedidoTienda, plataforma };
