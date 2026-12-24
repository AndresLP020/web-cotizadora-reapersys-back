import express, { Router } from 'express';
import { limitePeticiones, verificarUso } from '../auth.js';
import { ejecutarEnNegocio } from '../contexto.js';
import { Pedido } from '../models/Pedido.js';
import { buscarNegocio, buscarNegocioPorTienda, contextoDeNegocio, incluyeTienda } from '../plataforma.js';
import { borrarArchivos, guardarArchivo, leerArchivo, PRIVADOS, PUBLICOS } from '../tienda/archivos.js';
import { buscarProductos, categoriasPublicas, productoDePortada, productoPorId, urlImagen } from '../tienda/catalogo.js';
import { configPublica, obtenerDocumento, obtenerPublicada } from '../tienda/config.js';
import { crearPedidoTienda, folioDe, pedidoPorEnlace, seguimientoPublico } from '../tienda/pedidos.js';
import { contar } from '../tienda/contadores.js';
import { HttpError, serverError } from '../utils.js';

/**
 * API pública de la tienda en línea: sin sesión. Cada petición se ejecuta dentro de la base del negocio dueño
 * de la dirección, así que no hay consulta que pueda alcanzar datos de otro.
 */
const router = Router();
const MINUTO = 60_000;
const MAX_ENVIOS_ARCHIVO = 6;
let avisarPedido = null;

/** Lo registra la API principal para avisar por correo de los pedidos nuevos. */
export function alCrearPedidoTienda(fn) {
  avisarPedido = fn;
}

const NO_EXISTE = 'No encontramos esta tienda.';

async function entrar(negocio, req, res, next) {
  if (!negocio || negocio.estado !== 'activo' || !incluyeTienda(negocio)) return res.status(404).json({ error: NO_EXISTE });
  ejecutarEnNegocio(await contextoDeNegocio(negocio), () => next());
}

/** Resuelve la tienda por su dirección o, en la vista previa, por el token firmado del panel. */
async function resolverTienda(req, res, next) {
  try {
    const previa = req.query.preview ? verificarUso('vista-previa', req.query.preview) : null;
    if (req.query.preview && !previa) return res.status(401).json({ error: 'La vista previa venció. Recarga el panel.' });
    req.previa = Boolean(previa);
    await entrar(previa ? await buscarNegocio(previa.neg) : await buscarNegocioPorTienda(req.params.slug), req, res, next);
  } catch (err) {
    next(err);
  }
}

/** Configuración con la que se atiende: el borrador en la vista previa, si no la publicada. */
async function cargarConfig(req, res, next) {
  try {
    const config = req.previa ? (await obtenerDocumento()).borrador : await obtenerPublicada();
    if (!config) return res.status(404).json({ error: NO_EXISTE });
    if (!config.enabled && !req.previa) return res.status(404).json({ error: 'Tienda no disponible', codigo: 'apagada', nombre: config.marca.nombre });
    req.config = config;
    // La vista previa recibe todo y oculta en pantalla: así los interruptores del panel se ven al instante.
    req.ver = req.previa ? { precios: true, existencias: true } : { precios: config.showPrices, existencias: config.showStock };
    next();
  } catch (err) {
    next(err);
  }
}

const ruta = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    serverError(res, err);
  }
};

// Alto a propósito: las páginas las pide el servidor del sitio, que comparte una sola IP entre visitantes.
const lectura = limitePeticiones('tienda-lectura', 1200, MINUTO);
const escritura = limitePeticiones('tienda-pedido', 15, 10 * MINUTO);
const subida = limitePeticiones('tienda-archivo', 20, 10 * MINUTO);
const conteo = limitePeticiones('tienda-conteo', 40, 10 * MINUTO);
const rastreo = limitePeticiones('tienda-rastreo', 240, MINUTO);

router.get('/stores/:slug', lectura, resolverTienda, cargarConfig, ruta(async (req, res) => {
  const c = configPublica(req.config);
  res.json({
    ...c,
    marca: { ...c.marca, logo: c.marca.logo ? urlImagen(c.marca.logo) : null },
    destacado: await productoDePortada(req.config.portada.productoId, req.ver),
    categorias: (await categoriasPublicas()).map((x) => x.nombre),
  });
}));

router.get('/stores/:slug/categories', lectura, resolverTienda, cargarConfig, ruta(async (req, res) => res.json(await categoriasPublicas())));

router.get('/stores/:slug/products', lectura, resolverTienda, cargarConfig, ruta(async (req, res) => res.json(await buscarProductos(req.query, req.ver))));

router.get('/stores/:slug/products/:id', lectura, resolverTienda, cargarConfig, ruta(async (req, res) => {
  const p = await productoPorId(req.params.id, req.ver);
  if (!p) throw new HttpError(404, 'Este producto ya no está disponible.');
  res.json(p);
}));

/** Contador anónimo por día: una visita, o un clic en "Consultar por WhatsApp" de un producto. */
router.post('/stores/:slug/events', conteo, resolverTienda, cargarConfig, ruta(async (req, res) => {
  const { tipo, productoId } = req.body || {};
  if (tipo === 'consulta') {
    const p = await productoPorId(productoId, req.ver);
    if (!p) throw new HttpError(400, 'Producto inválido');
    if (!req.previa) await contar('consulta', p.id);
  } else if (tipo === 'visita') {
    if (!req.previa) await contar('visita');
  } else throw new HttpError(400, 'Evento inválido');
  res.status(204).end();
}));

router.post('/stores/:slug/orders', escritura, resolverTienda, cargarConfig, ruta(async (req, res) => {
  if (req.previa) throw new HttpError(403, 'La vista previa no crea pedidos.');
  const { pedido, repetido } = await crearPedidoTienda(req.config, req.body);
  if (!repetido && avisarPedido && req.config.contacto.correoAvisos) {
    Promise.resolve(avisarPedido({
      negocio: req.config.marca.nombre,
      slug: req.config.slug,
      correo: req.config.contacto.correoAvisos,
      folio: folioDe(pedido.id),
      total: pedido.total,
      productos: pedido.items.length,
      entrega: pedido.tienda.entrega,
      metodoPago: pedido.tienda.metodoPago,
    })).catch((err) => console.error('[tienda] No se pudo avisar del pedido', err));
  }
  res.status(repetido ? 200 : 201).json({ folio: folioDe(pedido.id), token: pedido.tienda.token, total: pedido.total });
}));

// El seguimiento y los archivos siguen funcionando con la tienda apagada: el pedido ya existe.
router.get('/stores/:slug/orders/:folio', rastreo, resolverTienda, ruta(async (req, res) => {
  const p = await pedidoPorEnlace(req.params.folio, req.query.token);
  res.json(seguimientoPublico(p));
}));

function subirArchivo(campo) {
  return ruta(async (req, res) => {
    const p = await pedidoPorEnlace(req.params.folio, req.query.token);
    const necesario = campo === 'comprobante' ? p.tienda.metodoPago === 'transferencia' : p.tienda.requiereReceta;
    if (!necesario) throw new HttpError(400, 'Este pedido no necesita ese archivo');
    const anterior = p.tienda[campo];
    const abierto = campo === 'comprobante' ? p.estado === 'por_pagar' : ['recibido', 'confirmado'].includes(p.tienda.estado);
    if (!abierto) throw new HttpError(400, 'Este pedido ya no recibe archivos');
    const envios = (anterior?.envios || 0) + 1;
    if (envios > MAX_ENVIOS_ARCHIVO) throw new HttpError(429, 'Ya enviaste varios archivos. Escríbenos por WhatsApp.');
    const { archivoId, tipo } = await guardarArchivo(PRIVADOS, req.body, { pdf: true });
    const guardado = await Pedido.findOneAndUpdate(
      { id: p.id, estado: p.estado, 'tienda.estado': p.tienda.estado },
      { $set: { [`tienda.${campo}`]: { archivoId, tipo, fecha: new Date().toISOString(), estado: 'pendiente', envios } } },
      { returnDocument: 'after' }
    ).lean();
    if (!guardado) {
      await borrarArchivos(PRIVADOS, [archivoId]);
      throw new HttpError(409, 'El pedido acaba de cambiar. Recarga la página.');
    }
    if (anterior) await borrarArchivos(PRIVADOS, [anterior.archivoId]);
    res.status(201).json(seguimientoPublico(guardado));
  });
}
const cuerpoArchivo = express.raw({ type: ['image/*', 'application/pdf'], limit: '8mb' });
router.post('/stores/:slug/orders/:folio/receipt', subida, resolverTienda, cuerpoArchivo, subirArchivo('comprobante'));
router.post('/stores/:slug/orders/:folio/prescription', subida, resolverTienda, cuerpoArchivo, subirArchivo('receta'));

function enviarArchivo(res, archivo, cache) {
  res.setHeader('Content-Type', archivo.tipo);
  res.setHeader('Cache-Control', cache);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.end(archivo.contenido);
}

router.get('/images/:negocio/:id', async (req, res, next) => {
  try {
    await entrar(await buscarNegocio(req.params.negocio), req, res, sinPeticion(async () => {
      const a = await leerArchivo(PUBLICOS, req.params.id);
      if (!a) return res.status(404).json({ error: 'Imagen no encontrada' });
      enviarArchivo(res, a, 'public, max-age=31536000, immutable');
    }, res));
  } catch (err) {
    next(err);
  }
});

/** Comprobantes y recetas: el token firmado dice de qué negocio y archivo se trata, y vence en minutos. */
router.get('/files/:token', async (req, res, next) => {
  try {
    const datos = verificarUso('archivo', req.params.token);
    if (!datos) return res.status(403).json({ error: 'El enlace venció. Vuelve a abrir el archivo desde el pedido.' });
    await entrar(await buscarNegocio(datos.neg), req, res, sinPeticion(async () => {
      const a = await leerArchivo(PRIVADOS, datos.archivo);
      if (!a) return res.status(404).json({ error: 'Archivo no encontrado' });
      enviarArchivo(res, a, 'private, no-store');
    }, res));
  } catch (err) {
    next(err);
  }
});

function sinPeticion(fn, res) {
  return () => fn().catch((err) => serverError(res, err));
}

export default router;
