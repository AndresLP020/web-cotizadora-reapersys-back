import crypto from 'node:crypto';
import { getNextId } from '../db.js';
import { MovimientoInventario } from '../models/MovimientoInventario.js';
import { Pedido } from '../models/Pedido.js';
import { Producto } from '../models/Producto.js';
import { aplicarStock, revertirStock } from '../stock.js';
import { HttpError, numero, redondear2, texto } from '../utils.js';
import { normalizarTelefono, vendeEnLinea } from './config.js';
import { pasoDe, unidadDe } from './productos.js';

const MAX_LINEAS = 60;
const redondear3 = (n) => Math.round(Number(n) * 1000) / 1000;
export const folioDe = (id) => `T-${id}`;

/** Total de un pedido o venta: productos más envío. */
export const totalDe = (items, envio = 0) => redondear2(items.reduce((s, it) => s + it.precio * it.cantidad, 0) + (Number(envio) || 0));

export function costoEnvio(config, entrega, subtotal) {
  if (entrega !== 'domicilio') return 0;
  const { costo, gratisDesde } = config.entrega;
  return gratisDesde > 0 && subtotal >= gratisDesde ? 0 : costo;
}

/** Arma las líneas con los precios de la base; del cliente solo se toman producto, opciones y cantidad. */
export function armarLineas(raw, porId) {
  if (!Array.isArray(raw) || raw.length === 0) throw new HttpError(400, 'Tu carrito está vacío');
  if (raw.length > MAX_LINEAS) throw new HttpError(400, 'El pedido tiene demasiados productos');
  return raw.map((l) => {
    const p = porId.get(Number(l?.id));
    if (!p || p.visibleEnTienda === false || p.estado === 'Inactivo') throw new HttpError(409, 'Un producto de tu carrito ya no está disponible. Quítalo para continuar.');
    const cantidad = redondear3(l.cantidad);
    const paso = pasoDe(p);
    const pasos = cantidad / paso;
    if (!Number.isFinite(cantidad) || cantidad <= 0 || cantidad > 10_000 || Math.abs(pasos - Math.round(pasos)) > 0.001) {
      throw new HttpError(400, `La cantidad de "${p.nombre}" no es válida`);
    }
    const elegidas = Array.isArray(l.opciones) ? l.opciones : [];
    const grupos = p.opciones || [];
    if (elegidas.some((e) => !grupos.some((g) => g.etiqueta === e?.grupo))) throw new HttpError(409, `Las opciones de "${p.nombre}" cambiaron. Vuelve a elegirlas.`);
    const opciones = [];
    for (const g of grupos) {
      const elegida = elegidas.find((e) => e.grupo === g.etiqueta);
      if (!elegida) {
        if (g.obligatorio !== false) throw new HttpError(400, `Elige ${g.etiqueta} para "${p.nombre}"`);
        continue;
      }
      const o = g.opciones.find((x) => x.etiqueta === elegida.opcion);
      if (!o) throw new HttpError(409, `Las opciones de "${p.nombre}" cambiaron. Vuelve a elegirlas.`);
      opciones.push({ grupo: g.etiqueta, opcion: o.etiqueta, precioExtra: numero(o.precioExtra) });
    }
    const detalle = opciones.map((o) => `${o.grupo}: ${o.opcion}`).join(', ');
    return {
      id: p.id,
      nombre: detalle ? `${p.nombre} (${detalle})` : p.nombre,
      producto: p.nombre,
      precio: redondear2(numero(p.precio) + opciones.reduce((s, o) => s + o.precioExtra, 0)),
      cantidad,
      costo: numero(p.costo),
      opciones,
      unidad: unidadDe(p),
      requiereReceta: p.requiereReceta === true,
    };
  });
}

/** Marca lo que se vende sin existencia y calcula lo que sí sale del inventario. */
export function repartirExistencia(items, porId) {
  const pedido = new Map();
  for (const it of items) pedido.set(it.id, redondear3((pedido.get(it.id) || 0) + it.cantidad));
  const deltas = {};
  for (const [id, cantidad] of pedido) {
    const p = porId.get(id);
    if (cantidad > numero(p.stock)) {
      if (!p.permitirBajoPedido) {
        const queda = Math.max(0, numero(p.stock));
        const u = unidadDe(p) === 'pieza' ? '' : ` ${unidadDe(p)}`;
        throw new HttpError(409, queda > 0 ? `Solo quedan ${queda}${u} de "${p.nombre}"` : `"${p.nombre}" se agotó`);
      }
      for (const it of items) if (it.id === id) it.bajoPedido = true;
    } else deltas[id] = -cantidad;
  }
  return deltas;
}

export async function registrarMovimientos(pedido, tipo, { usuario, ventaId } = {}) {
  const signo = { apartado: -1, venta: 0, liberado: 1 }[tipo];
  const fecha = new Date().toISOString();
  const filas = pedido.items
    .filter((it) => !it.bajoPedido)
    .map((it) => ({ fecha, productoId: it.id, nombre: it.nombre, tipo, cantidad: it.cantidad, delta: signo * it.cantidad, pedidoId: pedido.id, ventaId, usuario }));
  // La bitácora es informativa: una falla aquí no deshace un pedido ya guardado.
  if (filas.length) await MovimientoInventario.insertMany(filas).catch((err) => console.error('[tienda] No se pudo registrar el movimiento', pedido.id, err));
}

function validarCliente(config, b) {
  const nombre = texto(b.nombre, 100);
  if (nombre.length < 2) throw new HttpError(400, 'Escribe tu nombre');
  const telefono = normalizarTelefono(b.telefono);
  if (!/^\d{11,15}$/.test(telefono)) throw new HttpError(400, 'Escribe tu WhatsApp a 10 dígitos');
  const entrega = b.entrega;
  if (!['domicilio', 'recoger'].includes(entrega) || !config.entrega[entrega]) throw new HttpError(400, 'Elige una forma de entrega disponible');
  const direccion = entrega === 'domicilio' ? texto(b.direccion, 300) : '';
  if (entrega === 'domicilio' && direccion.length < 8) throw new HttpError(400, 'Escribe la dirección de entrega completa');
  const metodoPago = b.metodoPago;
  if (!['transferencia', 'efectivo'].includes(metodoPago) || !config.pago[metodoPago]) throw new HttpError(400, 'Elige una forma de pago disponible');
  return { nombre, telefono, entrega, direccion, metodoPago, notas: texto(b.notas, 300) };
}

/**
 * Crea un pedido de la tienda: recalcula todo en el servidor y aparta la existencia con la misma operación
 * atómica que usa la caja, así que tienda y mostrador nunca venden dos veces la última pieza.
 */
export async function crearPedidoTienda(config, cuerpo) {
  const b = cuerpo && typeof cuerpo === 'object' ? cuerpo : {};
  if (!vendeEnLinea(config)) throw new HttpError(403, 'Esta tienda no recibe pedidos en línea');
  const clave = texto(b.clave, 64);
  if (!/^[A-Za-z0-9-]{16,64}$/.test(clave)) throw new HttpError(400, 'Recarga la página e inténtalo de nuevo');
  const previo = await Pedido.findOne({ clave }).lean();
  if (previo) return { pedido: previo, repetido: true };

  const cliente = validarCliente(config, b);
  const ids = [...new Set((Array.isArray(b.items) ? b.items : []).slice(0, MAX_LINEAS).map((l) => Number(l?.id)).filter(Number.isInteger))];
  const porId = new Map((await Producto.find({ id: { $in: ids } }).lean()).map((p) => [p.id, p]));
  const items = armarLineas(b.items, porId);
  const subtotal = totalDe(items);
  const envio = costoEnvio(config, cliente.entrega, subtotal);
  const total = redondear2(subtotal + envio);
  // El total del navegador solo sirve para avisar: quien ya transfirió no debe enterarse después de otro precio.
  if (b.totalVisto != null && Math.abs(numero(b.totalVisto, NaN) - total) > 0.009) {
    throw new HttpError(409, `Los precios cambiaron: el total ahora es $${total.toFixed(2)}. Revisa tu pedido antes de confirmar.`);
  }

  const deltas = repartirExistencia(items, porId);
  let aplicados;
  try {
    aplicados = await aplicarStock(deltas);
  } catch (err) {
    if (err instanceof HttpError) throw new HttpError(409, 'Alguien acaba de comprar uno de tus productos y ya no alcanza la existencia. Revisa tu carrito.');
    throw err;
  }
  try {
    const ahora = new Date().toISOString();
    const pedido = await Pedido.create({
      id: await getNextId(Pedido),
      fecha: ahora,
      items,
      total,
      cliente: cliente.nombre,
      clienteId: null,
      estado: 'por_pagar',
      usuarioNombre: 'Tienda en línea',
      origen: 'tienda',
      clave,
      tienda: {
        estado: 'recibido',
        token: crypto.randomBytes(24).toString('base64url'),
        telefono: cliente.telefono,
        entrega: cliente.entrega,
        direccion: cliente.direccion,
        notas: cliente.notas,
        metodoPago: cliente.metodoPago,
        subtotal,
        envio,
        requiereReceta: items.some((it) => it.requiereReceta),
        historial: [{ estado: 'recibido', fecha: ahora, usuario: 'Cliente' }],
      },
    });
    await registrarMovimientos(pedido, 'apartado', { usuario: 'Tienda en línea' });
    return { pedido: pedido.toObject(), repetido: false };
  } catch (err) {
    await revertirStock(aplicados);
    if (err.code === 11000) {
      const gemelo = await Pedido.findOne({ clave }).lean();
      if (gemelo) return { pedido: gemelo, repetido: true };
    }
    throw err;
  }
}

/** Pedido de un enlace público: exige el token; con uno equivocado responde igual que si no existiera. */
export async function pedidoPorEnlace(folio, token) {
  const id = Number(/^T-(\d{1,12})$/.exec(String(folio))?.[1]);
  const p = id ? await Pedido.findOne({ id, origen: 'tienda' }).lean() : null;
  const a = Buffer.from(String(p?.tienda?.token ?? ''));
  const b = Buffer.from(String(token ?? ''));
  if (!p || a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new HttpError(404, 'No encontramos ese pedido. Revisa el enlace.');
  return p;
}

const PASO = { recibido: 1, confirmado: 1, en_preparacion: 2, en_camino: 3, listo_para_recoger: 3, entregado: 4, cancelado: 0 };

/** Lo que ve el cliente en el seguimiento: sin nombre, teléfono, dirección ni archivos. */
export function seguimientoPublico(p) {
  const t = p.tienda;
  const archivo = (a, necesario) => (necesario ? a?.estado ?? 'falta' : null);
  return {
    folio: folioDe(p.id),
    fecha: p.fecha,
    estado: t.estado,
    paso: PASO[t.estado],
    entrega: t.entrega,
    metodoPago: t.metodoPago,
    pagado: ['pagado', 'entregado'].includes(p.estado),
    subtotal: t.subtotal,
    envio: t.envio,
    total: p.total,
    items: p.items.map((it) => ({ nombre: it.nombre, cantidad: it.cantidad, unidad: it.unidad, importe: redondear2(it.precio * it.cantidad) })),
    comprobante: archivo(t.comprobante, t.metodoPago === 'transferencia'),
    comprobanteMotivo: t.comprobante?.estado === 'rechazado' ? t.comprobante.motivo || '' : null,
    receta: archivo(t.receta, t.requiereReceta),
  };
}

const SIGUIENTES = {
  recibido: ['confirmado'],
  confirmado: ['en_preparacion'],
  en_preparacion: ['en_camino', 'listo_para_recoger'],
  en_camino: ['entregado'],
  listo_para_recoger: ['entregado'],
};

/** Valida un avance de estado hecho a mano desde el panel. */
export function validarAvance(p, destino) {
  const t = p.tienda;
  if (!(SIGUIENTES[t.estado] || []).includes(destino)) throw new HttpError(400, 'Ese cambio de estado no corresponde a la etapa actual del pedido');
  if (destino === 'en_camino' && t.entrega !== 'domicilio') throw new HttpError(400, 'Este pedido se recoge en tienda');
  if (destino === 'listo_para_recoger' && t.entrega !== 'recoger') throw new HttpError(400, 'Este pedido es a domicilio');
  if (destino === 'confirmado' && t.metodoPago === 'transferencia') throw new HttpError(400, 'Valida el comprobante para confirmar este pedido');
  if (destino === 'entregado' && p.estado !== 'pagado') throw new HttpError(400, 'Cobra el pedido antes de marcarlo como entregado');
}

