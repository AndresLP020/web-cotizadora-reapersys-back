import express, { Router } from 'express';
import { firmarUso } from '../auth.js';
import { contextoActual } from '../contexto.js';
import { ConfigTienda } from '../models/ConfigTienda.js';
import { urlsDe } from '../plataforma.js';
import { borrarArchivos, guardarArchivo, PUBLICOS } from '../tienda/archivos.js';
import { invalidarCatalogo } from '../tienda/cache.js';
import { normalizarConfig, obtenerDocumento, problemasParaPublicar } from '../tienda/config.js';
import { serverError } from '../utils.js';

/** Tienda en línea dentro del POS (modo administrador del plan Combinada). La Tienda virtual tiene su propio panel. */
const router = Router();

const respuesta = (doc) => {
  const { negocio } = contextoActual();
  return {
    borrador: doc.borrador,
    publicada: doc.publicada ? { enabled: doc.publicada.enabled, fecha: doc.publicadaEn } : null,
    // Con cambios sin publicar el panel lo avisa.
    pendientes: JSON.stringify(doc.borrador) !== JSON.stringify(doc.publicada),
    negocioId: negocio.id,
    slug: negocio.tiendaSlug,
    url: urlsDe(negocio).tienda,
  };
};

router.get('/', async (req, res) => {
  try {
    res.json(respuesta(await obtenerDocumento()));
  } catch (err) {
    serverError(res, err);
  }
});

router.put('/', async (req, res) => {
  try {
    const actual = await obtenerDocumento();
    const borrador = normalizarConfig(req.body, actual.borrador);
    await ConfigTienda.updateOne({ clave: 'tienda' }, { $set: { borrador } });
    res.json(respuesta({ ...actual, borrador }));
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/publicar', async (req, res) => {
  try {
    const actual = await obtenerDocumento();
    const config = req.body && Object.keys(req.body).length ? normalizarConfig(req.body, actual.borrador) : actual.borrador;
    // Apagar la tienda no exige completar nada más.
    const problemas = config.enabled ? problemasParaPublicar(config) : [];
    if (problemas.length) return res.status(400).json({ error: problemas[0], problemas });
    const publicadaEn = new Date();
    await ConfigTienda.updateOne({ clave: 'tienda' }, { $set: { borrador: config, publicada: config, publicadaEn } });
    invalidarCatalogo();
    const anterior = actual.publicada?.marca?.logo;
    if (anterior && anterior !== config.marca.logo) await borrarArchivos(PUBLICOS, [anterior]);
    res.json(respuesta({ borrador: config, publicada: config, publicadaEn }));
  } catch (err) {
    serverError(res, err);
  }
});

/** Token temporal con el que la vista previa lee el borrador. */
router.post('/vista-previa', (req, res) => {
  res.json({ token: firmarUso('vista-previa', { neg: contextoActual().negocio.id }, 4) });
});

router.post('/logo', express.raw({ type: 'image/*', limit: '2mb' }), async (req, res) => {
  try {
    res.status(201).json({ id: (await guardarArchivo(PUBLICOS, req.body)).archivoId });
  } catch (err) {
    serverError(res, err);
  }
});

export default router;
