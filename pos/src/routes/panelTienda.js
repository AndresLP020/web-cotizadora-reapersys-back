import crypto from 'crypto';
import express, { Router } from 'express';
import { esHash, firmarUso, hashPassword, limiteIntentos, limitePeticiones, verificarPassword, verificarUso } from '../auth.js';
import { contextoActual, ejecutarEnNegocio } from '../contexto.js';
import { ConfigTienda } from '../models/ConfigTienda.js';
import { Producto } from '../models/Producto.js';
import {
  actualizarHashCuenta, buscarCuentaPorUsuario, buscarCuentaYNegocio, buscarNegocio, buscarNegocioPorTienda, contextoDeNegocio, incluyeCaja, incluyeTienda, urlsDe,
} from '../plataforma.js';
import { borrarArchivos, guardarArchivo, PUBLICOS } from '../tienda/archivos.js';
import { urlImagen } from '../tienda/catalogo.js';
import { crearCategoria, eliminarCategoria, listarCategorias, ordenarCategorias, renombrarCategoria } from '../tienda/categorias.js';
import { normalizarConfig, obtenerDocumento, obtenerPublicada, problemasParaPublicar } from '../tienda/config.js';
import { resumenSemana } from '../tienda/contadores.js';
import { actualizarProducto, crearProducto, eliminarProducto, importarProductos, listarProductos } from '../tienda/panelProductos.js';
import { HttpError, serverError } from '../utils.js';

/**
 * Panel propio de la Tienda virtual (/tienda/<slug>/admin). Es independiente del POS: tiene su inicio de sesión, y su
 * token solo sirve aquí, igual que el del POS no sirve para entrar. Todo ocurre en la base del negocio de la sesión.
 */
const router = Router({ mergeParams: true });

const USO = 'panel-tienda';
const HORAS_SESION = 12;
const HORAS_MANTENIDA = 30 * 24;
const limiteLogin = limiteIntentos('tienda-login');

/** Cambia al cambiar la contraseña: así se cierran las sesiones que ya estaban abiertas. */
const huellaDe = (cuenta) => crypto.createHash('sha256').update(cuenta.password).digest('base64url').slice(0, 16);

const ruta = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    serverError(res, err);
  }
};
const noDisponible = (res) => res.status(404).json({ error: 'Tienda no disponible' });
const alPos = (res) => res.status(403).json({ error: 'La tienda de este negocio se administra desde el punto de venta.', codigo: 'usa_pos' });

// ---------------------------------------------------------------------------
// Sin sesión
// ---------------------------------------------------------------------------

/** Marca del negocio para la pantalla de acceso, o el aviso de que se administra desde el POS. */
router.get('/acceso', limitePeticiones('tienda-acceso', 600, 60_000), ruta(async (req, res) => {
  const negocio = await buscarNegocioPorTienda(req.params.slug);
  if (!negocio || negocio.estado !== 'activo') return noDisponible(res);
  if (incluyeCaja(negocio)) return res.json({ tipo: 'pos' });
  const { marca } = await ejecutarEnNegocio(await contextoDeNegocio(negocio), async () => {
    const c = await obtenerPublicada();
    return { marca: c ? { nombre: c.marca.nombre, logo: c.marca.logo ? urlImagen(c.marca.logo) : null } : { nombre: negocio.nombre, logo: null } };
  });
  res.json({ tipo: 'tienda', marca });
}));

router.post('/login', ruta(async (req, res) => {
  if (limiteLogin.bloqueado(req)) return res.status(429).json({ error: 'Demasiados intentos fallidos. Espera 15 minutos e inténtalo de nuevo.' });
  const { usuario, password, mantener } = req.body || {};
  const pass = password != null ? String(password) : '';
  if (!usuario || !pass) throw new HttpError(400, 'Escribe tu usuario y tu contraseña.');
  const cuenta = await buscarCuentaPorUsuario(usuario);
  const valida = cuenta && cuenta.activo !== false && (await verificarPassword(pass, cuenta.password));
  const negocio = valida ? await buscarNegocio(cuenta.negocioId) : null;
  // Una cuenta del POS con su contraseña correcta recibe la dirección de su acceso.
  if (negocio && negocio.estado === 'activo' && incluyeCaja(negocio)) return alPos(res);
  // La cuenta de otra tienda se trata como desconocida: no se revela que existe.
  if (!negocio || negocio.tiendaSlug !== String(req.params.slug).toLowerCase()) {
    limiteLogin.fallo(req);
    return res.status(401).json({ error: 'Usuario o contraseña incorrectos.' });
  }
  if (negocio.estado !== 'activo') return res.status(403).json({ error: 'El acceso de este negocio está suspendido. Contacta a ReaperSys.' });
  if (cuenta.rol !== 'propietario') return res.status(403).json({ error: 'Solo el administrador del negocio puede entrar.' });
  if (!esHash(cuenta.password)) {
    cuenta.password = await hashPassword(pass);
    await actualizarHashCuenta(cuenta.id, cuenta.password);
  }
  limiteLogin.exito(req);
  res.json({ token: firmarUso(USO, { uid: cuenta.id, neg: negocio.id, h: huellaDe(cuenta) }, mantener === true ? HORAS_MANTENIDA : HORAS_SESION) });
}));

// ---------------------------------------------------------------------------
// Con sesión: se revalida la cuenta, el negocio y el plan en cada petición
// ---------------------------------------------------------------------------

router.use(async (req, res, next) => {
  try {
    const cabecera = req.headers.authorization || '';
    const sesion = verificarUso(USO, cabecera.startsWith('Bearer ') ? cabecera.slice(7) : null);
    const { cuenta, negocio } = sesion ? await buscarCuentaYNegocio(sesion.uid) : {};
    const vigente =
      cuenta && negocio && negocio.id === sesion.neg && cuenta.activo !== false && cuenta.rol === 'propietario' && huellaDe(cuenta) === sesion.h &&
      negocio.estado === 'activo' && negocio.tiendaSlug === String(req.params.slug).toLowerCase();
    if (!vigente) return res.status(401).json({ error: 'Tu sesión terminó. Inicia sesión de nuevo.' });
    if (incluyeCaja(negocio) || !incluyeTienda(negocio)) return alPos(res);
    req.cuenta = cuenta;
    ejecutarEnNegocio(await contextoDeNegocio(negocio), () => next());
  } catch (err) {
    next(err);
  }
});

const guardarConfig = (cambios) => ConfigTienda.updateOne({ clave: 'tienda' }, { $set: cambios });
const tomar = (origen, campos) => Object.fromEntries(campos.filter((k) => origen?.[k] !== undefined).map((k) => [k, origen[k]]));
const conLogo = (marca) => ({ ...marca, logoUrl: marca.logo ? urlImagen(marca.logo) : null });

router.get('/inicio', ruta(async (req, res) => {
  const [doc, productos, categorias, semana] = await Promise.all([obtenerDocumento(), listarProductos(), listarCategorias(), resumenSemana()]);
  const c = doc.publicada ?? doc.borrador;
  const visibles = productos.filter((p) => p.visible).length;
  res.json({
    negocio: { nombre: contextoActual().negocio.nombre, marca: conLogo(c.marca) },
    usuario: { nombre: req.cuenta.nombre || req.cuenta.usuario, usuario: req.cuenta.usuario },
    url: urlsDe(contextoActual().negocio).tienda,
    pasos: {
      logo: Boolean(c.marca.logo),
      productos: productos.length >= 5,
      estilo: Boolean(doc.aparienciaEn),
      whatsapp: Boolean(c.contacto.whatsapp),
      redes: Boolean(c.contacto.instagram || c.contacto.facebook),
    },
    productos: { visibles, ocultos: productos.length - visibles },
    categorias: categorias.length,
    visitas: semana.visitas,
    consultas: [...semana.consultas.values()].reduce((s, n) => s + n, 0),
    masConsultados: productos
      .map((p) => ({ id: p.id, nombre: p.nombre, categoria: p.categoria, precio: p.precio, imagen: p.imagenes[0]?.url ?? null, consultas: semana.consultas.get(p.id) ?? 0 }))
      .filter((p) => p.consultas > 0)
      .sort((a, b) => b.consultas - a.consultas)
      .slice(0, 5),
  });
}));

// --- Productos --------------------------------------------------------------

router.get('/productos', ruta(async (req, res) => res.json(await listarProductos())));
router.post('/productos', ruta(async (req, res) => res.status(201).json(await crearProducto(req.body))));
router.post('/productos/importar', ruta(async (req, res) => res.json(await importarProductos(req.body?.filas))));
router.put('/productos/:id', ruta(async (req, res) => res.json(await actualizarProducto(req.params.id, req.body))));
router.delete('/productos/:id', ruta(async (req, res) => {
  await eliminarProducto(req.params.id);
  res.status(204).end();
}));

const subirImagen = ruta(async (req, res) => {
  const { archivoId } = await guardarArchivo(PUBLICOS, req.body);
  res.status(201).json({ id: archivoId, url: urlImagen(archivoId) });
});
router.post('/imagenes', express.raw({ type: 'image/*', limit: '4mb' }), subirImagen);

// --- Categorías -------------------------------------------------------------

const cambiarCategorias = (fn, estado = 200) => ruta(async (req, res) => {
  await fn(req);
  res.status(estado).json(await listarCategorias());
});
router.get('/categorias', cambiarCategorias(async () => {}));
router.post('/categorias', cambiarCategorias((req) => crearCategoria(req.body?.nombre), 201));
router.put('/categorias', cambiarCategorias((req) => ordenarCategorias(req.body?.orden)));
router.put('/categorias/:nombre', cambiarCategorias((req) => renombrarCategoria(req.params.nombre, req.body?.nombre)));
router.delete('/categorias/:nombre', cambiarCategorias((req) => eliminarCategoria(req.params.nombre)));

// --- Apariencia (borrador hasta publicar) -------------------------------------

const APARIENCIA = ['layout', 'theme', 'accent', 'showPrices'];
const vistaApariencia = (borrador, publicada) => {
  const actual = tomar(borrador, APARIENCIA);
  return { ...actual, pendientes: JSON.stringify(actual) !== JSON.stringify(tomar(publicada, APARIENCIA)) };
};

router.get('/apariencia', ruta(async (req, res) => {
  const doc = await obtenerDocumento();
  res.json(vistaApariencia(doc.borrador, doc.publicada));
}));

router.put('/apariencia', ruta(async (req, res) => {
  const doc = await obtenerDocumento();
  const borrador = normalizarConfig(tomar(req.body, APARIENCIA), doc.borrador);
  await guardarConfig({ borrador });
  res.json(vistaApariencia(borrador, doc.publicada));
}));

router.post('/apariencia/publicar', ruta(async (req, res) => {
  const doc = await obtenerDocumento();
  const borrador = normalizarConfig(tomar(req.body, APARIENCIA), doc.borrador);
  const publicada = { ...(doc.publicada ?? borrador), ...tomar(borrador, APARIENCIA) };
  const ahora = new Date();
  await guardarConfig({ borrador, publicada, publicadaEn: ahora, aparienciaEn: ahora });
  res.json(vistaApariencia(borrador, publicada));
}));

/** Token temporal con el que la vista previa lee el borrador. */
router.post('/vista-previa', (req, res) => res.json({ token: firmarUso('vista-previa', { neg: contextoActual().negocio.id }, 4) }));

// --- Datos del negocio (se guardan y publican a la vez) ------------------------

const DATOS = { marca: ['nombre', 'logo', 'lema'], portada: ['titulo', 'subtitulo', 'productoId'], contacto: ['whatsapp', 'correo', 'direccion', 'horario', 'instagram', 'facebook'] };
const vistaDatos = (c) => ({
  marca: conLogo(tomar(c.marca, DATOS.marca)),
  portada: tomar(c.portada, DATOS.portada),
  anuncio: c.anuncio,
  contacto: tomar(c.contacto, DATOS.contacto),
  url: urlsDe(contextoActual().negocio).tienda,
});

router.get('/datos', ruta(async (req, res) => {
  const doc = await obtenerDocumento();
  res.json(vistaDatos(doc.publicada ?? doc.borrador));
}));

router.put('/datos', ruta(async (req, res) => {
  const doc = await obtenerDocumento();
  const cambios = { ...tomar(req.body, ['anuncio']), ...Object.fromEntries(Object.entries(DATOS).map(([k, campos]) => [k, tomar(req.body?.[k], campos)])) };
  const anterior = doc.publicada ?? doc.borrador;
  const publicada = normalizarConfig(cambios, anterior);
  const problemas = problemasParaPublicar(publicada);
  if (problemas.length) return res.status(400).json({ error: problemas[0], problemas });
  if (publicada.portada.productoId !== null && !(await Producto.exists({ id: publicada.portada.productoId }))) throw new HttpError(400, 'El producto de la portada ya no existe. Elige otro.');
  await guardarConfig({ borrador: normalizarConfig(cambios, doc.borrador), publicada, publicadaEn: new Date() });
  const viejo = anterior.marca.logo;
  if (viejo && viejo !== publicada.marca.logo) await borrarArchivos(PUBLICOS, [viejo]);
  res.json(vistaDatos(publicada));
}));

export default router;
