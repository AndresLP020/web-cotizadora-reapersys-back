import { Router } from 'express';
import { getNextId } from '../db.js';
import { Pedido } from '../models/Pedido.js';
import { Venta } from '../models/Venta.js';
import { Producto } from '../models/Producto.js';
import { Cliente } from '../models/Cliente.js';
import { firmarUso, requirePermiso, tienePermiso } from '../auth.js';
import { HttpError, numero, redondear2, serverError, texto } from '../utils.js';
import { contextoActual } from '../contexto.js';
import { incluyeCaja } from '../plataforma.js';
import { aplicarStock, revertirStock } from '../stock.js';
import { registrarMovimientos, validarAvance } from '../tienda/pedidos.js';
import { cancelarVenta, recalcularEstado, validarItems } from './ventas.js';

const router = Router();
const ESTADOS = ['por_pagar', 'pagado', 'entregado', 'cancelado'];

/** Lo que el cliente ya debía antes de este pedido (ventas a crédito con saldo, igual que en Deudores). */
export async function saldoDeCliente(clienteId) {
  if (clienteId == null) return null;
  const [r] = await Venta.aggregate([
    { $match: { clienteId: Number(clienteId), estado: 'pendiente', pendiente: { $gt: 0 } } },
    { $group: { _id: null, total: { $sum: '$pendiente' } } },
  ]);
  return redondear2(r?.total || 0);
}

const quien = (req) => ({ login: req.sesion?.sub, nombre: texto(req.sesion?.nombre || req.sesion?.sub, 120) });

router.get('/', async (req, res) => {
  try {
    const filtro = {};
    const estados = String(req.query.estado || '')
      .split(',')
      .filter((e) => ESTADOS.includes(e));
    if (estados.length) filtro.estado = { $in: estados };
    if (req.query.desde) filtro.fecha = { $gte: new Date(String(req.query.desde)).toISOString() };
    if (req.query.origen === 'tienda') filtro.origen = 'tienda';
    if (req.query.origen === 'caja') filtro.origen = { $ne: 'tienda' };
    const limite = Math.min(Number(req.query.limite) || 200, 1000);
    res.json(await Pedido.find(filtro).sort({ id: -1 }).limit(limite).select('-clave').lean());
  } catch (err) {
    if (err instanceof RangeError) return res.status(400).json({ error: 'Fecha inválida' });
    serverError(res, err);
  }
});

/** Pedidos de la tienda que nadie ha atendido (contador del menú). */
router.get('/tienda/nuevos', async (req, res) => {
  try {
    const filtro = { origen: 'tienda', 'tienda.estado': 'recibido' };
    const [nuevos, ultimo] = await Promise.all([Pedido.countDocuments(filtro), Pedido.findOne({ origen: 'tienda' }).sort({ id: -1 }).select('id').lean()]);
    res.json({ nuevos, ultimoId: ultimo?.id ?? 0 });
  } catch (err) {
    serverError(res, err);
  }
});

router.get('/:id', async (req, res) => {
  try {
    const p = await Pedido.findOne({ id: Number(req.params.id) }).lean();
    if (!p) return res.status(404).json({ error: 'Pedido no encontrado' });
    res.json(p);
  } catch (err) {
    serverError(res, err);
  }
});

/** Tomar pedido: aparta los productos del inventario y queda pendiente de pago en caja. */
router.post('/', requirePermiso('hacerVentas'), async (req, res) => {
  try {
    if (!incluyeCaja(contextoActual().negocio)) throw new HttpError(403, 'Tu plan no incluye ventas de mostrador');
    const { items, cliente, clienteId } = req.body || {};
    const itemsPedido = validarItems(items);
    const ids = [...new Set(itemsPedido.map((it) => it.id))];
    const productos = await Producto.find({ id: { $in: ids } }).lean();
    const porId = new Map(productos.map((p) => [p.id, p]));
    for (const it of itemsPedido) {
      const prod = porId.get(it.id);
      if (!prod) throw new HttpError(400, `El producto "${it.nombre}" no existe`);
      if ((prod.estado || 'Activo') !== 'Activo') throw new HttpError(400, `El producto "${prod.nombre}" está dado de baja`);
      it.nombre = prod.nombre;
      it.costo = numero(prod.costo);
    }
    let clienteDoc = null;
    if (clienteId) {
      clienteDoc = await Cliente.findOne({ id: Number(clienteId) }).lean();
      if (!clienteDoc) throw new HttpError(400, 'El cliente seleccionado no existe');
    }

    const deltas = {};
    for (const it of itemsPedido) deltas[it.id] = (deltas[it.id] || 0) - it.cantidad;
    const aplicados = await aplicarStock(deltas);
    try {
      const yo = quien(req);
      const pedido = await Pedido.create({
        id: await getNextId(Pedido),
        fecha: new Date().toISOString(),
        items: itemsPedido,
        total: redondear2(itemsPedido.reduce((s, it) => s + it.precio * it.cantidad, 0)),
        cliente: clienteDoc?.nombre || texto(cliente, 120),
        clienteId: clienteDoc?.id ?? null,
        estado: 'por_pagar',
        usuario: yo.login,
        usuarioNombre: yo.nombre,
      });
      // Para imprimir en el ticket el total de la cuenta del cliente.
      const saldoCliente = await saldoDeCliente(pedido.clienteId).catch(() => null);
      res.status(201).json({ ...pedido.toObject(), saldoCliente });
    } catch (err) {
      await revertirStock(aplicados);
      throw err;
    }
  } catch (err) {
    serverError(res, err);
  }
});

/**
 * Cobrar: registra la venta (sin volver a descontar inventario, ya estaba apartado).
 * Acepta pago parcial con cliente, igual que una venta a crédito. En los pedidos de la tienda en línea
 * es el único punto donde nace la venta: al recibir el efectivo o al validar la transferencia.
 */
async function cobrarPedido(id, { pagado, clienteId } = {}, yo, { transferencia = false } = {}) {
  const actual = await Pedido.findOne({ id }).lean();
  if (!actual) throw new HttpError(404, 'Pedido no encontrado');
  if (actual.estado !== 'por_pagar') {
    throw new HttpError(400, actual.estado === 'cancelado' ? 'El pedido está cancelado' : 'Este pedido ya fue pagado');
  }
  const total = redondear2(actual.total);
  const recibido = pagado == null || pagado === '' ? total : numero(pagado, NaN);
  if (!Number.isFinite(recibido) || recibido < 0) throw new HttpError(400, 'El monto pagado no es válido');
  const pagadoVenta = redondear2(Math.min(recibido, total));

  const idCliente = clienteId ?? actual.clienteId;
  let clienteDoc = null;
  if (idCliente) {
    clienteDoc = await Cliente.findOne({ id: Number(idCliente) }).lean();
    if (!clienteDoc) throw new HttpError(400, 'El cliente seleccionado no existe');
  }
  if (pagadoVenta < total && !clienteDoc) {
    throw new HttpError(400, 'Para dejar saldo pendiente (venta a crédito) selecciona un cliente');
  }

  // Marcar como pagado de forma atómica: si dos cajas cobran a la vez, solo una gana.
  const ahora = new Date().toISOString();
  const enLinea = actual.origen === 'tienda';
  const set = { estado: 'pagado', cajero: yo.login, cajeroNombre: yo.nombre, fechaPago: ahora };
  const cambios = { $set: set };
  if (enLinea && actual.tienda.estado === 'recibido') {
    set['tienda.estado'] = 'confirmado';
    cambios.$push = { 'tienda.historial': { estado: 'confirmado', fecha: ahora, usuario: yo.nombre } };
  }
  if (transferencia) set['tienda.comprobante.estado'] = 'validado';
  const tomado = await Pedido.findOneAndUpdate(
    { id, estado: 'por_pagar', ...(enLinea ? { 'tienda.estado': actual.tienda.estado } : {}) },
    cambios,
    { returnDocument: 'after' }
  );
  if (!tomado) throw new HttpError(409, 'Otra caja acaba de cobrar o cancelar este pedido');

  try {
    const venta = new Venta({
      id: await getNextId(Venta),
      fecha: ahora,
      items: actual.items,
      total,
      pagado: pagadoVenta,
      cliente: clienteDoc?.nombre || actual.cliente || '',
      clienteId: clienteDoc?.id ?? null,
      abonos: [],
      reembolsos: [],
      // La venta queda a nombre de quien tomó el pedido (es quien atendió al cliente).
      usuario: actual.usuario,
      usuarioNombre: actual.usuarioNombre,
      pedidoId: id,
      ...(enLinea ? { origen: 'tienda', metodoPago: transferencia ? 'transferencia' : 'efectivo', envio: actual.tienda.envio } : {}),
    });
    recalcularEstado(venta);
    await venta.save();
    tomado.ventaId = venta.id;
    if (clienteDoc) {
      tomado.cliente = clienteDoc.nombre;
      tomado.clienteId = clienteDoc.id;
    }
    await tomado.save();
    if (enLinea) await registrarMovimientos(actual, 'venta', { usuario: yo.nombre, ventaId: venta.id });
    return { pedido: tomado.toObject(), venta: venta.toObject(), cambio: redondear2(recibido - pagadoVenta) };
  } catch (err) {
    await Pedido.updateOne({ id }, { $set: { estado: 'por_pagar', ...(enLinea ? { tienda: actual.tienda } : {}) }, $unset: { cajero: 1, cajeroNombre: 1, fechaPago: 1 } });
    throw err;
  }
}

router.post('/:id/pagar', requirePermiso('cobrarEnCaja'), async (req, res) => {
  try {
    res.json(await cobrarPedido(Number(req.params.id), req.body || {}, quien(req)));
  } catch (err) {
    serverError(res, err);
  }
});

// ---------------------------------------------------------------------------
// Pedidos de la tienda en línea
// ---------------------------------------------------------------------------

async function pedidoTienda(id) {
  const p = await Pedido.findOne({ id: Number(id), origen: 'tienda' }).lean();
  if (!p) throw new HttpError(404, 'Pedido no encontrado');
  return p;
}

/** Validar la transferencia: confirma el pedido y registra la venta. */
router.post('/:id/tienda/validar', requirePermiso('cobrarEnCaja'), async (req, res) => {
  try {
    const p = await pedidoTienda(req.params.id);
    if (p.tienda.metodoPago !== 'transferencia') throw new HttpError(400, 'Este pedido se paga en efectivo: cóbralo al entregarlo');
    if (!p.tienda.comprobante) throw new HttpError(400, 'El cliente todavía no sube su comprobante');
    res.json((await cobrarPedido(p.id, {}, quien(req), { transferencia: true })).pedido);
  } catch (err) {
    serverError(res, err);
  }
});

/** Rechazar el comprobante: el cliente ve el motivo y puede subir otro. */
router.post('/:id/tienda/rechazar', requirePermiso('cobrarEnCaja'), async (req, res) => {
  try {
    const p = await Pedido.findOneAndUpdate(
      { id: Number(req.params.id), origen: 'tienda', estado: 'por_pagar', 'tienda.comprobante.estado': 'pendiente' },
      { $set: { 'tienda.comprobante.estado': 'rechazado', 'tienda.comprobante.motivo': texto(req.body?.motivo, 200) } },
      { returnDocument: 'after' }
    ).lean();
    if (!p) throw new HttpError(400, 'No hay un comprobante por revisar en este pedido');
    res.json(p);
  } catch (err) {
    serverError(res, err);
  }
});

router.post('/:id/tienda/estado', requirePermiso('hacerVentas'), async (req, res) => {
  try {
    const p = await pedidoTienda(req.params.id);
    const destino = String(req.body?.estado ?? '');
    validarAvance(p, destino);
    const yo = quien(req);
    const ahora = new Date().toISOString();
    const entrega = destino === 'entregado' ? { estado: 'entregado', entregadoPor: yo.login, entregadoPorNombre: yo.nombre, fechaEntrega: ahora } : {};
    const nuevo = await Pedido.findOneAndUpdate(
      { id: p.id, estado: p.estado, 'tienda.estado': p.tienda.estado },
      { $set: { ...entrega, 'tienda.estado': destino }, $push: { 'tienda.historial': { estado: destino, fecha: ahora, usuario: yo.nombre } } },
      { returnDocument: 'after' }
    ).lean();
    if (!nuevo) throw new HttpError(409, 'Alguien más acaba de cambiar este pedido. Actualiza la lista.');
    res.json(nuevo);
  } catch (err) {
    serverError(res, err);
  }
});

/** Enlace firmado (10 minutos) para ver el comprobante o la receta. */
router.get('/:id/tienda/archivo/:cual', async (req, res) => {
  try {
    if (!tienePermiso(req.sesion, 'hacerVentas') && !tienePermiso(req.sesion, 'cobrarEnCaja')) throw new HttpError(403, 'No tienes permiso para ver este archivo');
    const cual = req.params.cual === 'receta' ? 'receta' : 'comprobante';
    const a = (await pedidoTienda(req.params.id)).tienda[cual];
    if (!a) throw new HttpError(404, 'El cliente no ha subido ese archivo');
    const token = firmarUso('archivo', { neg: contextoActual().negocio.id, archivo: a.archivoId }, 1 / 6);
    res.json({ ruta: `/public/files/${token}`, tipo: a.tipo });
  } catch (err) {
    serverError(res, err);
  }
});

/** Entregar: quien atiende confirma que ya se pagó y entrega la mercancía. */
router.post('/:id/entregar', requirePermiso('hacerVentas'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const yo = quien(req);
    const p = await Pedido.findOneAndUpdate(
      // Los pedidos de la tienda se entregan desde su propio flujo (/:id/tienda/estado).
      { id, estado: 'pagado', origen: { $ne: 'tienda' } },
      { $set: { estado: 'entregado', entregadoPor: yo.login, entregadoPorNombre: yo.nombre, fechaEntrega: new Date().toISOString() } },
      { returnDocument: 'after' }
    ).lean();
    if (!p) {
      const actual = await Pedido.findOne({ id }).lean();
      if (!actual) return res.status(404).json({ error: 'Pedido no encontrado' });
      const motivo = actual.origen === 'tienda' && actual.estado === 'pagado' ? 'Avanza el pedido en línea paso a paso hasta entregarlo' : {
        por_pagar: 'Todavía no se ha pagado en caja: no se puede entregar',
        entregado: 'Este pedido ya fue entregado',
        cancelado: 'El pedido está cancelado',
      }[actual.estado];
      return res.status(400).json({ error: motivo || 'No se puede entregar este pedido' });
    }
    res.json(p);
  } catch (err) {
    serverError(res, err);
  }
});

/** Cancelar un pedido que no se pagó: regresa los productos al inventario. */
router.post('/:id/cancelar', async (req, res) => {
  try {
    if (!tienePermiso(req.sesion, 'hacerVentas') && !tienePermiso(req.sesion, 'cobrarEnCaja')) {
      return res.status(403).json({ error: 'No tienes permiso para cancelar pedidos' });
    }
    const id = Number(req.params.id);
    const ahora = new Date().toISOString();
    const yo = quien(req);
    const previo = await Pedido.findOne({ id }).lean();
    if (previo?.origen === 'tienda' && ['pagado', 'entregado'].includes(previo.estado)) {
      // Ya se cobró: cancelar implica devolver el dinero, igual que cancelar la venta en Historial.
      if (!req.sesion?.admin) return res.status(403).json({ error: 'Este pedido ya se cobró: entra al modo administrador para cancelarlo' });
      const venta = await Venta.findOne({ id: previo.ventaId });
      if (!venta) throw new HttpError(409, 'No se encontró la venta de este pedido');
      await cancelarVenta(venta, yo.nombre);
      return res.json(await Pedido.findOne({ id }).lean());
    }
    const enLinea = previo?.origen === 'tienda';
    const p = await Pedido.findOneAndUpdate(
      { id, estado: 'por_pagar' },
      {
        $set: { estado: 'cancelado', fechaCancelacion: ahora, canceladoPor: yo.nombre, ...(enLinea ? { 'tienda.estado': 'cancelado' } : {}) },
        ...(enLinea ? { $push: { 'tienda.historial': { estado: 'cancelado', fecha: ahora, usuario: yo.nombre } } } : {}),
      },
      { returnDocument: 'after' }
    );
    if (!p) {
      const actual = await Pedido.findOne({ id }).lean();
      if (!actual) return res.status(404).json({ error: 'Pedido no encontrado' });
      return res.status(400).json({
        error: actual.estado === 'cancelado' ? 'El pedido ya estaba cancelado' : 'Un pedido pagado no se cancela aquí: cancela la venta en Historial',
      });
    }
    const deltas = {};
    for (const it of p.items || []) {
      if (it.id != null && !it.bajoPedido && (await Producto.exists({ id: it.id }))) deltas[it.id] = (deltas[it.id] || 0) + (Number(it.cantidad) || 0);
    }
    try {
      await aplicarStock(deltas);
    } catch (err) {
      await Pedido.updateOne({ id }, { $set: { estado: 'por_pagar', ...(enLinea ? { tienda: previo.tienda } : {}) }, $unset: { fechaCancelacion: 1, canceladoPor: 1 } });
      throw err;
    }
    if (enLinea) await registrarMovimientos(p, 'liberado', { usuario: yo.nombre });
    res.json(p.toObject());
  } catch (err) {
    serverError(res, err);
  }
});

export default router;
