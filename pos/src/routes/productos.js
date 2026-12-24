import express, { Router } from 'express';
import { getNextId } from '../db.js';
import { Producto } from '../models/Producto.js';
import { requirePermiso, tienePermiso } from '../auth.js';
import { archivosDe, camposTienda } from '../tienda/productos.js';
import { borrarArchivos, guardarArchivo, PUBLICOS } from '../tienda/archivos.js';
import { HttpError, numero, redondear2, serverError, texto } from '../utils.js';

const router = Router();

function noNegativo(valor, campo) {
  const n = numero(valor, NaN);
  if (!Number.isFinite(n) || n < 0) throw new HttpError(400, `${campo} debe ser un número mayor o igual a 0`);
  return n;
}

/** Valor guardado comparable con el que llega: un campo que nunca se guardó equivale a su valor vacío. */
function sinVacios(guardado, nuevo) {
  if (guardado !== undefined && guardado !== null) return guardado;
  if (Array.isArray(nuevo)) return [];
  if (nuevo === '') return '';
  return nuevo === false ? false : guardado;
}

async function validarCodigoLibre(codigo, idActual) {
  if (!codigo) return;
  const otro = await Producto.findOne({ codigo, ...(idActual ? { id: { $ne: idActual } } : {}) }).select('nombre').lean();
  if (otro) throw new HttpError(400, `El código ${codigo} ya lo usa "${otro.nombre}"`);
}

router.get('/', async (req, res) => {
  try {
    const proveedorId = req.query.proveedorId != null ? Number(req.query.proveedorId) : null;
    const query = proveedorId != null && Number.isFinite(proveedorId) ? { proveedorId } : {};
    const productos = await Producto.find(query).sort({ id: 1 }).lean();
    res.json(productos);
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/codigo/:codigo', async (req, res) => {
  try {
    const p = await Producto.findOne({ codigo: String(req.params.codigo) }).lean();
    if (!p) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(p);
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/:id', async (req, res) => {
  try {
    const p = await Producto.findOne({ id: Number(req.params.id) }).lean();
    if (!p) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(p);
  } catch (err) {
    serverError(res, err);
  }
});

/** Sube una imagen (el archivo es el cuerpo de la petición) y devuelve su id para guardarla en el producto. */
router.post('/imagenes', requirePermiso('actualizarProductos'), express.raw({ type: 'image/*', limit: '4mb' }), async (req, res) => {
  try {
    res.status(201).json({ id: (await guardarArchivo(PUBLICOS, req.body)).archivoId });
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/', requirePermiso('actualizarProductos'), async (req, res) => {
  try {
    const { nombre, codigo, categoria, precio, costo, stock, stockMinimo, estado, esGranel, proveedorId } = req.body || {};
    const nombreLimpio = texto(nombre, 200);
    if (!nombreLimpio) throw new HttpError(400, 'El nombre del producto es requerido');
    const codigoLimpio = texto(codigo, 60);
    await validarCodigoLibre(codigoLimpio);
    const tienda = camposTienda(req.body || {});
    const id = await getNextId(Producto);
    const nuevo = await Producto.create({
      id,
      nombre: nombreLimpio,
      codigo: codigoLimpio || String(id).padStart(10, '0'),
      categoria: texto(categoria, 80),
      precio: redondear2(noNegativo(precio ?? 0, 'El precio')),
      costo: redondear2(noNegativo(costo ?? 0, 'El costo')),
      stock: noNegativo(stock ?? 0, 'El stock'),
      stockMinimo: noNegativo(stockMinimo ?? 0, 'El stock mínimo'),
      estado: estado === 'Inactivo' ? 'Inactivo' : 'Activo',
      esGranel: Boolean(esGranel),
      proveedorId: proveedorId != null && proveedorId !== '' ? Number(proveedorId) : undefined,
      ...tienda,
    });
    res.status(201).json(nuevo.toObject());
  } catch (err) {
    serverError(res, err);
  }
});

router.put('/:id', async (req, res) => {
  try {
    const doc = await Producto.findOne({ id: Number(req.params.id) });
    if (!doc) return res.status(404).json({ error: 'Producto no encontrado' });
    const { nombre, codigo, categoria, precio, costo, stock, stockMinimo, estado, esGranel, proveedorId } = req.body || {};

    // Dar de baja (estado Inactivo) y modificar datos son permisos distintos.
    const cambiaEstado = estado != null && estado !== (doc.estado || 'Activo');
    // El formulario envía todos los campos: solo cuenta como modificación lo que realmente cambia.
    const distinto = (nuevo, actual) => {
      if (nuevo === undefined) return false;
      if (typeof actual === 'number' || typeof nuevo === 'number') return numero(nuevo, NaN) !== numero(actual, NaN);
      if (typeof actual === 'boolean') return Boolean(nuevo) !== actual;
      return String(nuevo ?? '').trim() !== String(actual ?? '').trim();
    };
    const tienda = camposTienda(req.body || {});
    const actual = doc.toObject();
    const cambiaDatos =
      Object.entries(tienda).some(([k, v]) => JSON.stringify(v) !== JSON.stringify(sinVacios(actual[k], v))) ||
      distinto(nombre, doc.nombre) ||
      distinto(codigo, doc.codigo) ||
      distinto(categoria, doc.categoria) ||
      distinto(precio, doc.precio) ||
      distinto(costo, doc.costo) ||
      distinto(stock, doc.stock) ||
      distinto(stockMinimo, doc.stockMinimo) ||
      distinto(esGranel, doc.esGranel ?? false) ||
      (proveedorId !== undefined && (proveedorId ?? null) !== (doc.proveedorId ?? null) && Number(proveedorId) !== doc.proveedorId);
    if (cambiaEstado && !tienePermiso(req.sesion, 'darDeBajaProductos')) {
      return res.status(403).json({ error: 'No tienes permiso para dar de baja o reactivar productos' });
    }
    if (cambiaDatos && !tienePermiso(req.sesion, 'actualizarProductos')) {
      return res.status(403).json({ error: 'No tienes permiso para modificar productos' });
    }

    if (nombre != null) {
      const n = texto(nombre, 200);
      if (!n) throw new HttpError(400, 'El nombre del producto es requerido');
      doc.nombre = n;
    }
    if (codigo != null) {
      const c = texto(codigo, 60);
      if (c !== doc.codigo) await validarCodigoLibre(c, doc.id);
      doc.codigo = c || String(doc.id).padStart(10, '0');
    }
    if (categoria != null) doc.categoria = texto(categoria, 80);
    if (precio != null) doc.precio = redondear2(noNegativo(precio, 'El precio'));
    if (costo != null) doc.costo = redondear2(noNegativo(costo, 'El costo'));
    if (stock != null) doc.stock = noNegativo(stock, 'El stock');
    if (stockMinimo != null) doc.stockMinimo = noNegativo(stockMinimo, 'El stock mínimo');
    if (estado != null) doc.estado = estado === 'Inactivo' ? 'Inactivo' : 'Activo';
    if (esGranel != null) doc.esGranel = Boolean(esGranel);
    if (proveedorId !== undefined) doc.proveedorId = proveedorId != null && proveedorId !== '' ? Number(proveedorId) : null;
    const imagenesAntes = archivosDe(actual.imagenes);
    doc.set(tienda);
    await doc.save();
    if (tienda.imagenes) {
      const quedan = new Set(archivosDe(tienda.imagenes));
      await borrarArchivos(PUBLICOS, imagenesAntes.filter((i) => !quedan.has(i)));
    }
    res.json(doc.toObject());
  } catch (err) {
    serverError(res, err);
  }
});

/**
 * Surtir: suma lo comprado al stock actual (no lo reemplaza) y, si se envía, actualiza el precio de compra.
 * El $inc es atómico, así que una venta hecha al mismo tiempo no se pierde.
 */
router.post('/:id/surtir', requirePermiso('actualizarProductos'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const actual = await Producto.findOne({ id }).select('esGranel').lean();
    if (!actual) return res.status(404).json({ error: 'Producto no encontrado' });

    let cantidad = numero(req.body?.cantidad, NaN);
    if (!Number.isFinite(cantidad) || cantidad <= 0) throw new HttpError(400, 'La cantidad comprada debe ser mayor a 0');
    if (actual.esGranel) cantidad = Math.round(cantidad * 1000) / 1000;
    else if (!Number.isInteger(cantidad)) throw new HttpError(400, 'La cantidad debe ser un número entero de piezas');

    // Suma y redondeo en una sola operación atómica (el redondeo evita residuos como 2.3000000000000003 kg).
    const set = { stock: { $round: [{ $add: [{ $ifNull: ['$stock', 0] }, cantidad] }, 3] } };
    const costo = req.body?.costo;
    if (costo != null && costo !== '') set.costo = { $literal: redondear2(noNegativo(costo, 'El precio de compra')) };

    const doc = await Producto.findOneAndUpdate({ id }, [{ $set: set }], { returnDocument: 'after' }).lean();
    if (!doc) return res.status(404).json({ error: 'Producto no encontrado' });
    res.json(doc);
  } catch (err) {
    serverError(res, err);
  }
});

router.delete('/:id', requirePermiso('borrarProductos'), async (req, res) => {
  try {
    const borrado = await Producto.findOneAndDelete({ id: Number(req.params.id) }).lean();
    if (!borrado) return res.status(404).json({ error: 'Producto no encontrado' });
    await borrarArchivos(PUBLICOS, archivosDe(borrado.imagenes));
    res.status(204).send();
  } catch (err) {
    serverError(res, err);
  }
});

export default router;
