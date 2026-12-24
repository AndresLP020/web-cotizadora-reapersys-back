import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RequestHandler } from 'express';
import { API_PREFIX } from '../app.setup';
import { NotificationsService } from '../modules/notifications/notifications.service';
import { type PosPlataforma, PosPlatformService } from './pos-platform.service';

/** Prefijo de la API del punto de venta (fuera del versionado /api/v1 de NestJS). */
export const POS_PREFIX = `/${API_PREFIX}/pos`;

interface PedidoTiendaAviso {
  negocio: string;
  slug: string;
  correo: string;
  folio: string;
  total: number;
  productos: number;
  entrega: string;
  metodoPago: string;
}

type PosModule = {
  alCrearPedidoTienda: (fn: (aviso: PedidoTiendaAviso) => Promise<void>) => void;
  crearPosApp: () => RequestHandler;
  iniciarPos: () => Promise<void>;
  detenerPos: () => Promise<void>;
  plataforma: PosPlataforma;
};

/**
 * El POS es código ESM (backend/pos, `"type": "module"`) y este proyecto compila a CommonJS:
 * `import()` se conserva tal cual (TypeScript lo convertiría en `require`).
 */
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- única forma de conservar import() nativo al compilar a CommonJS.
const importEsm = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<PosModule>;

/**
 * Monta la API del punto de venta (Express) dentro del servidor de NestJS en /api/pos.
 * Debe llamarse después de configureApp (para heredar helmet, CORS y `trust proxy`)
 * y antes de app.listen (para quedar antes del manejador 404 de NestJS).
 *
 * POS_ENABLED=false lo desactiva (por ejemplo, en un despliegue sin punto de venta).
 */
export async function mountPos(app: NestExpressApplication): Promise<void> {
  const logger = new Logger('PuntoDeVenta');
  if (['false', '0'].includes((process.env.POS_ENABLED ?? 'true').trim().toLowerCase())) {
    logger.log('Punto de venta desactivado (POS_ENABLED=false).');
    return;
  }

  // dist/pos/pos.bootstrap.js y src/pos/pos.bootstrap.ts están al mismo nivel respecto a backend/pos.
  const entry = path.resolve(__dirname, '..', '..', 'pos', 'src', 'app.js');
  const pos = await importEsm(pathToFileURL(entry).href);
  await pos.iniciarPos();
  app.use(POS_PREFIX, pos.crearPosApp());
  // El panel administrativo (/api/v1/admin/pos) gestiona negocios y cuentas con estas funciones.
  app.get(PosPlatformService).attach(pos.plataforma);

  // Los pedidos de la tienda en línea se avisan con la misma cola de correo del resto del sistema.
  const notifications = app.get(NotificationsService, { strict: false });
  pos.alCrearPedidoTienda((p) =>
    notifications.scheduleForStoreOrder(p.correo, p.slug, { store: p.negocio, folio: p.folio, totalCents: Math.round(p.total * 100), items: p.productos, delivery: p.entrega, payment: p.metodoPago }),
  );

  const httpServer = app.getHttpServer() as { once(event: 'close', listener: () => void): void };
  httpServer.once('close', () => void pos.detenerPos().catch(() => undefined));

  logger.log(`API del punto de venta montada en ${POS_PREFIX}`);
}
