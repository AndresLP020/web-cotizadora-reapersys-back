/**
 * Tienda en línea y regresión de ventas, pedidos y existencias del POS, contra MongoDB real
 * (MONGODB_URI, por omisión el contenedor local). Usa bases propias de la prueba y las borra al terminar.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import { after, before, test } from 'node:test';
import express from 'express';

const marca = crypto.randomBytes(4).toString('hex');
process.env.MONGODB_URI ||= 'mongodb://localhost:27018/?replicaSet=rs0&directConnection=true';
process.env.POS_MONGODB_URI = '';
process.env.POS_PLATAFORMA_DB_NAME = `prueba_plataforma_${marca}`;
process.env.POS_AUTH_SECRET = 'secreto-de-prueba';
process.env.PUBLIC_APP_URL = 'https://sitio.prueba/';

const { hostname, port } = new URL(process.env.MONGODB_URI.replace(/^mongodb(\+srv)?:/, 'http:'));
const hayMongo = await new Promise((ok) => {
  const s = net.connect({ host: hostname, port: Number(port) || 27017, timeout: 1500 }, () => (s.destroy(), ok(true)));
  s.on('error', () => ok(false)).on('timeout', () => (s.destroy(), ok(false)));
});
const opciones = { skip: hayMongo ? false : 'MongoDB no está disponible' };

let pos;
let mongoose;
let servidor;
let base;
const negocios = {};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);

async function pedir(metodo, ruta, { token, cuerpo, tipo } = {}) {
  const res = await fetch(base + ruta, {
    method: metodo,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(cuerpo !== undefined ? { 'Content-Type': tipo || 'application/json' } : {}) },
    body: cuerpo === undefined ? undefined : tipo ? cuerpo : JSON.stringify(cuerpo),
  });
  const texto = await res.text();
  let datos = texto;
  try {
    datos = JSON.parse(texto);
  } catch {
    // respuesta binaria o vacía
  }
  return { estado: res.status, datos, cabeceras: res.headers };
}

async function alta(clave, plan) {
  const slug = `prueba-${clave}-${marca}`;
  const n = await pos.plataforma.crearNegocio({
    nombre: `Prueba ${clave} ${marca}`, plan, ...(plan === 'tienda' ? {} : { adminPassword: 'admin-prueba' }),
    propietario: { usuario: `${clave}-${marca}`, password: 'clave-prueba', nombre: 'Dueña' },
  });
  assert.equal(n.slug, slug);
  if (plan === 'tienda') {
    const { datos } = await pedir('POST', `/tienda-admin/${slug}/login`, { cuerpo: { usuario: `${clave}-${marca}`, password: 'clave-prueba' } });
    negocios[clave] = { id: n.id, slug, panel: datos.token, ficha: n };
    return negocios[clave];
  }
  const { datos } = await pedir('POST', '/auth/login', { cuerpo: { usuario: `${clave}-${marca}`, password: 'clave-prueba' } });
  const admin = await pedir('POST', '/auth/verify-admin', { token: datos.token, cuerpo: { password: 'admin-prueba' } });
  negocios[clave] = { id: n.id, slug, vendedor: datos.token, admin: admin.datos.token, sesion: datos, ficha: n };
  return negocios[clave];
}

const CONFIG = {
  mode: 'pos',
  contacto: { whatsapp: '55 1234 5678', correoAvisos: 'interno@example.com' },
  entrega: { domicilio: true, costo: 39, gratisDesde: 999, recoger: true },
  pago: { transferencia: true, banco: 'Banco', clabe: '032180000118359719', titular: 'Titular', efectivo: true },
};
const producto = async (n, datos) => (await pedir('POST', '/productos', { token: n.admin, cuerpo: { categoria: 'General', costo: 5, ...datos } })).datos;
const stock = async (n, id) => (await pedir('GET', `/productos/${id}`, { token: n.admin })).datos.stock;
const comprar = (n, items, extra = {}) =>
  pedir('POST', `/public/stores/${n.slug}/orders`, {
    cuerpo: { clave: crypto.randomUUID(), nombre: 'Clienta', telefono: '5512345678', entrega: 'recoger', metodoPago: 'efectivo', items, ...extra },
  });
const idDe = (r) => Number(r.datos.folio.slice(2));
let ip = 0;

before(async () => {
  if (!hayMongo) return;
  pos = await import('../src/app.js');
  mongoose = (await import('../src/mongoose.js')).default;
  await pos.iniciarPos();
  const app = express();
  app.set('trust proxy', true);
  // Cada petición llega de otra IP para no chocar con los límites (que tienen su propia prueba).
  app.use((req, _res, next) => {
    req.headers['x-forwarded-for'] = req.headers['x-prueba-ip'] || `10.0.${(ip >> 8) & 255}.${ip++ & 255}`;
    next();
  });
  app.use(pos.crearPosApp());
  servidor = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  base = `http://127.0.0.1:${servidor.address().port}`;
  await alta('a', 'combinada');
  await alta('b', 'combinada');
  await alta('solo', undefined);
  await alta('web', 'tienda');
  await alta('web2', 'tienda');
  for (const k of ['a', 'b']) {
    const r = await pedir('POST', '/tienda/publicar', { token: negocios[k].admin, cuerpo: CONFIG });
    assert.equal(r.estado, 200, JSON.stringify(r.datos));
  }
});

after(async () => {
  if (!hayMongo) return;
  const cliente = mongoose.connection.getClient();
  for (const n of Object.values(negocios)) await cliente.db(`pos_${n.slug.replace(/-/g, '_')}`).dropDatabase();
  await cliente.db(process.env.POS_PLATAFORMA_DB_NAME).dropDatabase();
  await new Promise((ok) => servidor.close(ok));
  await pos.detenerPos();
});

test('caja: vender, corregir y cancelar mueve la existencia como siempre', opciones, async () => {
  const n = negocios.a;
  const p = await producto(n, { nombre: 'Refresco', precio: 20, stock: 10 });
  const v = await pedir('POST', '/ventas', { token: n.vendedor, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 20, cantidad: 3 }], pagado: 100 } });
  assert.equal(v.estado, 201);
  assert.equal(v.datos.total, 60);
  assert.equal(v.datos.cambio, 40);
  assert.equal(await stock(n, p.id), 7);
  const e = await pedir('PUT', `/ventas/${v.datos.id}`, { token: n.admin, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 20, cantidad: 1 }] } });
  assert.equal(e.datos.total, 20);
  assert.equal(e.datos.reembolso, 40);
  assert.equal(await stock(n, p.id), 9);
  assert.equal((await pedir('POST', `/ventas/${v.datos.id}/cancelar`, { token: n.admin })).datos.estado, 'cancelada');
  assert.equal((await pedir('POST', `/ventas/${v.datos.id}/cancelar`, { token: n.admin })).estado, 400);
  assert.equal(await stock(n, p.id), 10);
  assert.equal((await pedir('POST', '/ventas', { token: n.vendedor, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 20, cantidad: 11 }] } })).estado, 400);
});

test('caja: pedido, cobro, entrega y devolución', opciones, async () => {
  const n = negocios.a;
  const p = await producto(n, { nombre: 'Queso', precio: 100, stock: 5, esGranel: true });
  const o = await pedir('POST', '/pedidos', { token: n.vendedor, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 100, cantidad: 1.5 }] } });
  assert.equal(o.estado, 201);
  assert.equal(await stock(n, p.id), 3.5);
  const pago = await pedir('POST', `/pedidos/${o.datos.id}/pagar`, { token: n.admin, cuerpo: { pagado: 200 } });
  assert.equal(pago.datos.cambio, 50);
  assert.equal(pago.datos.venta.origen, undefined);
  assert.equal((await pedir('POST', `/pedidos/${o.datos.id}/pagar`, { token: n.admin })).estado, 400);
  assert.equal((await pedir('POST', `/pedidos/${o.datos.id}/cancelar`, { token: n.vendedor })).estado, 400);
  assert.equal((await pedir('POST', `/pedidos/${o.datos.id}/entregar`, { token: n.vendedor })).datos.estado, 'entregado');
  const d = await pedir('POST', '/devoluciones', { token: n.admin, cuerpo: { ventaId: pago.datos.venta.id, items: [{ id: p.id, nombre: 'x', cantidad: 0.5, precio: 1, tipo: 'revendible' }] } });
  assert.equal(d.datos.reembolso, 50);
  assert.equal(await stock(n, p.id), 4);
  const o2 = await pedir('POST', '/pedidos', { token: n.vendedor, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 100, cantidad: 1 }] } });
  assert.equal((await pedir('POST', `/pedidos/${o2.datos.id}/cancelar`, { token: n.vendedor })).datos.estado, 'cancelado');
  assert.equal(await stock(n, p.id), 4);
});

test('planes: solo POS no alcanza la tienda', opciones, async () => {
  const { solo } = negocios;
  assert.equal(solo.sesion.usuario.negocio.plan, 'pos');
  assert.equal((await pedir('GET', '/tienda', { token: solo.admin })).estado, 403);
  assert.equal((await pedir('POST', '/tienda/publicar', { token: solo.admin, cuerpo: CONFIG })).estado, 403);
  assert.equal((await pedir('GET', `/public/stores/${solo.slug}`)).estado, 404);
  assert.equal((await pedir('GET', '/nominas', { token: solo.admin })).estado, 200);
  // Bajar de plan apaga la tienda pública de inmediato.
  await pos.plataforma.actualizarNegocio(negocios.b.id, { plan: 'pos' });
  assert.equal((await pedir('GET', `/public/stores/${negocios.b.slug}`)).estado, 404);
  await pos.plataforma.actualizarNegocio(negocios.b.id, { plan: 'combinada' });
});

test('borrador y publicado; validaciones; dirección única', opciones, async () => {
  const { a, b } = negocios;
  const g = await pedir('PUT', '/tienda', { token: a.admin, cuerpo: { theme: 'oscuro', accent: '#0E7C66' } });
  assert.equal(g.datos.pendientes, true);
  assert.equal((await pedir('GET', `/public/stores/${a.slug}`)).datos.theme, 'claro');
  const { datos: vp } = await pedir('POST', '/tienda/vista-previa', { token: a.admin });
  assert.equal((await pedir('GET', `/public/stores/vista-previa?preview=${vp.token}`)).datos.theme, 'oscuro');
  assert.equal((await pedir('GET', '/productos', { token: vp.token })).estado, 401, 'el token de vista previa no abre sesión');
  assert.equal((await pedir('GET', `/public/stores/${a.slug}?preview=${a.admin}`)).estado, 401, 'la sesión no sirve de vista previa');
  await pedir('POST', '/tienda/publicar', { token: a.admin });
  assert.equal((await pedir('GET', `/public/stores/${a.slug}`)).datos.theme, 'oscuro');
  // La dirección solo la cambia ReaperSys: lo que mande el negocio se ignora.
  const conSlug = await pedir('POST', '/tienda/publicar', { token: b.admin, cuerpo: { ...CONFIG, slug: a.slug } });
  assert.deepEqual([conSlug.estado, conSlug.datos.slug, conSlug.datos.pendientes], [200, b.slug, false]);
  assert.equal(conSlug.datos.url, `https://sitio.prueba/tienda/${b.slug}`);
  const mala = await pedir('POST', '/tienda/publicar', { token: b.admin, cuerpo: { pago: { clabe: '032180000118359710' } } });
  assert.match(mala.datos.error, /CLABE/);
  assert.equal((await pedir('PUT', '/tienda', { token: b.admin, cuerpo: { accent: 'rojo' } })).estado, 400);
});

test('público: sin datos internos, ocultos ni de otro negocio', opciones, async () => {
  const { a, b } = negocios;
  const visible = await producto(a, { nombre: 'Café Olé', precio: 80, stock: 4, proveedorId: 9, categoria: 'Bebidas' });
  const oculto = await producto(a, { nombre: 'Oculto', precio: 1, stock: 4, visibleEnTienda: false });
  const inactivo = await producto(a, { nombre: 'Inactivo', precio: 1, stock: 4, estado: 'Inactivo' });
  const r = await pedir('GET', `/public/stores/${a.slug}/products?q=cafe%20ole`);
  assert.deepEqual(r.datos.productos.map((p) => p.id), [visible.id]);
  const tienda = (await pedir('GET', `/public/stores/${a.slug}`)).datos;
  assert.ok(tienda.destacado, 'la portada trae un producto');
  // El único "costo" público es el del envío, que va en la configuración y no en los productos.
  assert.ok(!JSON.stringify([r.datos, tienda.destacado]).includes('"costo'));
  const crudo = JSON.stringify([r.datos, tienda]);
  for (const k of ['proveedor', 'stockMinimo', 'codigo', 'correoAvisos', 'interno@example.com']) assert.ok(!crudo.includes(`"${k}`) && !crudo.includes(`${k}"`), k);
  for (const p of [oculto, inactivo]) {
    assert.equal((await pedir('GET', `/public/stores/${a.slug}/products/${p.id}`)).estado, 404);
    assert.equal((await comprar(a, [{ id: p.id, cantidad: 1 }])).estado, 409);
  }
  const enB = await pedir('GET', `/public/stores/${b.slug}/products`);
  assert.equal(enB.datos.total, 0);
  const o = await comprar(a, [{ id: visible.id, cantidad: 1 }]);
  assert.equal((await pedir('GET', `/public/stores/${b.slug}/orders/${o.datos.folio}?token=${o.datos.token}`)).estado, 404);
  assert.equal((await pedir('GET', `/public/stores/${a.slug}/orders/${o.datos.folio}?token=x`)).estado, 404);
  const s = await pedir('GET', `/public/stores/${a.slug}/orders/${o.datos.folio}?token=${o.datos.token}`);
  assert.equal(s.datos.paso, 1);
  assert.ok(!JSON.stringify(s.datos).includes('Clienta') && !JSON.stringify(s.datos).includes('5512345678'));
  assert.equal((await pedir('GET', `/pedidos/${idDe(o)}`, { token: b.admin })).estado, 404);
});

test('pedido completo: variantes, por kg, envío, comprobante, confirmar, entregar y cancelar', opciones, async () => {
  const n = negocios.a;
  const vestido = await producto(n, { nombre: 'Vestido', precio: 300, stock: 5, opciones: [
    { etiqueta: 'Talla', opciones: [{ etiqueta: 'CH' }, { etiqueta: 'G', precioExtra: 50 }] },
    { etiqueta: 'Empaque', obligatorio: false, opciones: [{ etiqueta: 'Regalo', precioExtra: 10 }] },
  ] });
  const carne = await producto(n, { nombre: 'Arrachera', precio: 380, stock: 4, esGranel: true });
  const items = [{ id: vestido.id, cantidad: 1, precio: 1, opciones: [{ grupo: 'Talla', opcion: 'G' }] }, { id: carne.id, cantidad: 1.5 }];
  assert.equal((await comprar(n, [{ id: vestido.id, cantidad: 1 }])).estado, 400, 'falta la talla');
  assert.equal((await comprar(n, [{ id: vestido.id, cantidad: 1, opciones: [{ grupo: 'Talla', opcion: 'XL' }] }])).estado, 409);
  assert.equal((await comprar(n, [{ id: vestido.id, cantidad: 1.5, opciones: items[0].opciones }])).estado, 400);
  assert.equal((await comprar(n, [{ id: carne.id, cantidad: 0.3 }])).estado, 400);
  assert.equal((await comprar(n, items, { entrega: 'domicilio', direccion: 'Calle 1, Centro', totalVisto: 10 })).estado, 409);
  assert.equal(await stock(n, vestido.id), 5, 'los intentos fallidos no apartan nada');

  const clave = crypto.randomUUID();
  const datos = { clave, entrega: 'domicilio', direccion: 'Calle 1, Centro', metodoPago: 'transferencia', totalVisto: 959, total: 1 };
  const [o, otra] = await Promise.all([comprar(n, items, datos), comprar(n, items, datos)]);
  assert.equal(o.datos.total, 959, JSON.stringify(o.datos)); // 350 + 570 + 39 de envío
  assert.equal(o.datos.folio, otra.datos.folio, 'el doble clic no duplica');
  assert.equal(await stock(n, vestido.id), 4);
  assert.equal(await stock(n, carne.id), 2.5);

  const id = idDe(o);
  assert.equal((await pedir('GET', '/pedidos/tienda/nuevos', { token: n.vendedor })).datos.nuevos >= 1, true);
  const validar = () => pedir('POST', `/pedidos/${id}/tienda/validar`, { token: n.admin });
  assert.equal((await validar()).estado, 400, 'sin comprobante no se valida');
  const enlace = `/public/stores/${n.slug}/orders/${o.datos.folio}`;
  assert.equal((await pedir('POST', `${enlace}/receipt?token=${o.datos.token}`, { cuerpo: Buffer.from('<html>no soy imagen</html>'), tipo: 'image/png' })).estado, 400);
  assert.equal((await pedir('POST', `${enlace}/receipt?token=otro`, { cuerpo: JPEG, tipo: 'image/jpeg' })).estado, 404);
  assert.equal((await pedir('POST', `${enlace}/prescription?token=${o.datos.token}`, { cuerpo: JPEG, tipo: 'image/jpeg' })).estado, 400);
  assert.equal((await pedir('POST', `${enlace}/receipt?token=${o.datos.token}`, { cuerpo: JPEG, tipo: 'image/jpeg' })).datos.comprobante, 'pendiente');
  await pedir('POST', `/pedidos/${id}/tienda/rechazar`, { token: n.admin, cuerpo: { motivo: 'No se lee' } });
  assert.equal((await pedir('GET', `${enlace}?token=${o.datos.token}`)).datos.comprobanteMotivo, 'No se lee');
  await pedir('POST', `${enlace}/receipt?token=${o.datos.token}`, { cuerpo: JPEG, tipo: 'image/jpeg' });

  const archivo = await pedir('GET', `/pedidos/${id}/tienda/archivo/comprobante`, { token: n.vendedor });
  const visto = await pedir('GET', archivo.datos.ruta);
  assert.equal(visto.estado, 200);
  assert.equal(visto.cabeceras.get('content-type'), 'image/jpeg');
  assert.equal((await pedir('GET', archivo.datos.ruta + 'x')).estado, 403);
  const idArchivo = (await pedir('GET', `/pedidos/${id}`, { token: n.admin })).datos.tienda.comprobante.archivoId;
  assert.equal((await pedir('GET', `/public/images/${n.id}/${idArchivo}`)).estado, 404, 'un comprobante no sale por la ruta pública');

  const ok = await validar();
  assert.equal(ok.datos.tienda.estado, 'confirmado', JSON.stringify(ok.datos));
  assert.equal(ok.datos.estado, 'pagado');
  assert.equal(await stock(n, vestido.id), 4, 'confirmar no descuenta dos veces');
  const venta = (await pedir('GET', '/ventas', { token: n.admin })).datos.find((v) => v.id === ok.datos.ventaId);
  assert.deepEqual([venta.total, venta.envio, venta.origen, venta.pagado], [959, 39, 'tienda', 959]);
  assert.equal(venta.items[0].nombre, 'Vestido (Talla: G)');
  assert.equal((await validar()).estado, 400);

  const avanzar = (estado) => pedir('POST', `/pedidos/${id}/tienda/estado`, { token: n.vendedor, cuerpo: { estado } });
  assert.equal((await avanzar('entregado')).estado, 400);
  assert.equal((await avanzar('en_preparacion')).estado, 200);
  assert.equal((await avanzar('listo_para_recoger')).estado, 400);
  assert.equal((await avanzar('en_camino')).estado, 200);
  assert.equal((await pedir('GET', `${enlace}?token=${o.datos.token}`)).datos.paso, 3);
  assert.equal((await pedir('POST', `/pedidos/${id}/cancelar`, { token: n.vendedor })).estado, 403, 'ya cobrado: solo administrador');
  const c = await pedir('POST', `/pedidos/${id}/cancelar`, { token: n.admin });
  assert.equal(c.datos.tienda.estado, 'cancelado');
  assert.equal(await stock(n, vestido.id), 5);
  assert.equal(await stock(n, carne.id), 4);
  const conn = mongoose.connection.useDb(`pos_${n.slug.replace(/-/g, '_')}`);
  const movs = await conn.collection('movimientoinventarios').find({ pedidoId: id }).toArray();
  assert.deepEqual(movs.map((m) => m.tipo).sort(), ['apartado', 'apartado', 'liberado', 'liberado', 'venta', 'venta']);
  assert.equal(movs.reduce((s, m) => s + m.delta, 0), 0);
});

test('efectivo: la venta nace al cobrar, no al confirmar', opciones, async () => {
  const n = negocios.a;
  const p = await producto(n, { nombre: 'Pan', precio: 10, stock: 10 });
  const o = await comprar(n, [{ id: p.id, cantidad: 2 }]);
  const id = idDe(o);
  const ventas = async () => (await pedir('GET', '/ventas', { token: n.admin })).datos.filter((v) => v.pedidoId === id).length;
  const avanzar = (estado) => pedir('POST', `/pedidos/${id}/tienda/estado`, { token: n.vendedor, cuerpo: { estado } });
  assert.equal((await avanzar('confirmado')).estado, 200);
  await avanzar('en_preparacion');
  await avanzar('listo_para_recoger');
  assert.equal(await ventas(), 0);
  assert.equal((await avanzar('entregado')).estado, 400);
  const pago = await pedir('POST', `/pedidos/${id}/pagar`, { token: n.admin, cuerpo: { pagado: 50 } });
  assert.equal(pago.datos.cambio, 30);
  assert.equal(pago.datos.pedido.tienda.estado, 'listo_para_recoger', 'cobrar no regresa el avance');
  assert.equal(await ventas(), 1);
  assert.equal((await avanzar('entregado')).datos.estado, 'entregado');
  assert.equal(await stock(n, p.id), 8);
});

test('la última pieza se vende una sola vez entre tienda y caja', opciones, async () => {
  const n = negocios.a;
  const p = await producto(n, { nombre: 'Última', precio: 10, stock: 1 });
  const rs = await Promise.all([
    ...Array.from({ length: 6 }, () => comprar(n, [{ id: p.id, cantidad: 1 }])),
    ...Array.from({ length: 6 }, () => pedir('POST', '/ventas', { token: n.vendedor, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 10, cantidad: 1 }] } })),
  ]);
  assert.equal(rs.filter((r) => r.estado === 201).length, 1);
  assert.equal(await stock(n, p.id), 0);
  assert.equal((await comprar(n, [{ id: p.id, cantidad: 1 }])).estado, 409);
});

test('bajo pedido: se vende sin existencia y nunca regresa inventario fantasma', opciones, async () => {
  const n = negocios.a;
  const p = await producto(n, { nombre: 'Encargo', precio: 100, stock: 0, permitirBajoPedido: true });
  const o1 = await comprar(n, [{ id: p.id, cantidad: 2 }]);
  assert.equal(o1.estado, 201);
  await pedir('POST', `/pedidos/${idDe(o1)}/cancelar`, { token: n.vendedor });
  assert.equal(await stock(n, p.id), 0);
  const o2 = await comprar(n, [{ id: p.id, cantidad: 2 }], { entrega: 'domicilio', direccion: 'Calle 1, Centro' });
  const { venta } = (await pedir('POST', `/pedidos/${idDe(o2)}/pagar`, { token: n.admin, cuerpo: {} })).datos;
  const e = await pedir('PUT', `/ventas/${venta.id}`, { token: n.admin, cuerpo: { items: [{ id: p.id, nombre: 'x', precio: 100, cantidad: 1 }] } });
  assert.equal(e.datos.total, 139, 'corregir el ticket conserva el envío');
  assert.equal(await stock(n, p.id), 0);
  await pedir('POST', `/ventas/${venta.id}/cancelar`, { token: n.admin });
  assert.equal(await stock(n, p.id), 0);
  assert.equal((await pedir('GET', `/pedidos/${idDe(o2)}`, { token: n.admin })).datos.tienda.estado, 'cancelado', 'cancelar la venta en Historial cancela el pedido');
});

test('catálogo digital y precios ocultos: la API no vende ni revela precios', opciones, async () => {
  const n = negocios.b;
  const p = await producto(n, { nombre: 'Foco', precio: 39, stock: 7, requiereReceta: true, opciones: [{ etiqueta: 'Luz', opciones: [{ etiqueta: 'Fría', precioExtra: 5 }] }] });
  const publicar = (c) => pedir('POST', '/tienda/publicar', { token: n.admin, cuerpo: { ...CONFIG, ...c } });
  await publicar({ mode: 'catalogo', showStock: false });
  let t = (await pedir('GET', `/public/stores/${n.slug}`)).datos;
  assert.deepEqual([t.vende, t.pago, t.entrega], [false, null, null]);
  assert.equal((await comprar(n, [{ id: p.id, cantidad: 1 }])).estado, 403);
  assert.equal((await pedir('GET', `/public/stores/${n.slug}/products/${p.id}`)).datos.existencia, null);
  await publicar({ mode: 'pos', showPrices: false });
  t = (await pedir('GET', `/public/stores/${n.slug}/products/${p.id}`)).datos;
  assert.deepEqual([t.precio, t.opciones[0].opciones[0].precioExtra, t.precioVariable], [null, 0, false]);
  assert.equal((await comprar(n, [{ id: p.id, cantidad: 1 }])).estado, 403);
  await publicar({ enabled: false });
  assert.equal((await pedir('GET', `/public/stores/${n.slug}`)).datos.codigo, 'apagada');
});

test('productos: imágenes, campos opcionales y caché al día', opciones, async () => {
  const n = negocios.a;
  const sube = async () => (await pedir('POST', '/productos/imagenes', { token: n.admin, cuerpo: JPEG, tipo: 'image/jpeg' })).datos.id;
  const [detalle, miniatura] = [await sube(), await sube()];
  const p = await producto(n, { nombre: 'Con foto', precio: 10, stock: 3, imagenes: [{ detalle, miniatura }] });
  const ver = async () => (await pedir('GET', `/public/stores/${n.slug}/products/${p.id}`)).datos;
  const img = (await ver()).imagenes[0].detalle;
  assert.equal((await pedir('GET', img)).cabeceras.get('content-type'), 'image/jpeg');
  assert.equal((await pedir('GET', img.replace(`/${n.id}/`, `/${negocios.b.id}/`))).estado, 404);
  await pedir('PUT', `/productos/${p.id}`, { token: n.admin, cuerpo: { precio: 12 } });
  const v = await ver();
  assert.deepEqual([v.precio, v.imagenes.length], [12, 1], 'lo que no se envía se conserva');
  await pedir('PUT', `/productos/${p.id}`, { token: n.admin, cuerpo: { imagenes: [] } });
  assert.equal((await pedir('GET', img)).estado, 404);
  assert.equal((await pedir('PUT', `/productos/${p.id}`, { token: n.vendedor, cuerpo: { destacado: true } })).estado, 403);
});

test('alta: dirección única, accesos de cada plan y tienda publicada desde el inicio', opciones, async () => {
  const { a, solo, web } = negocios;
  const sitio = 'https://sitio.prueba';
  assert.deepEqual(a.ficha.urls, { tienda: `${sitio}/tienda/${a.slug}`, administracion: null, pos: `${sitio}/pos/login` });
  assert.deepEqual(solo.ficha.urls, { tienda: null, administracion: null, pos: `${sitio}/pos/login` });
  assert.deepEqual(web.ficha.urls, { tienda: `${sitio}/tienda/${web.slug}`, administracion: `${sitio}/tienda/${web.slug}/admin`, pos: null });
  assert.equal(solo.ficha.tiendaSlug, null);
  const t = await pedir('GET', `/public/stores/${web.slug}`);
  assert.deepEqual([t.estado, t.datos.mode, t.datos.administracion, t.datos.categorias.length], [200, 'catalogo', 'tienda', 0]);
  assert.equal((await pedir('GET', `/public/stores/${a.slug}`)).datos.administracion, 'pos');

  // Mismo nombre: identificador y dirección con sufijo.
  const { plataforma } = pos;
  const otro = await plataforma.crearNegocio({ nombre: `Prueba web ${marca}`, plan: 'tienda', propietario: { usuario: `rep-${marca}`, password: 'clave-prueba' } });
  negocios.rep = { id: otro.id, slug: otro.slug };
  assert.deepEqual([otro.slug, otro.tiendaSlug], [`${web.slug}-2`, `${web.slug}-2`]);
  await assert.rejects(plataforma.crearNegocio({ nombre: 'Otro', slug: web.slug, plan: 'tienda', propietario: { usuario: `rep2-${marca}`, password: 'clave-prueba' } }), { status: 409 });
  await assert.rejects(plataforma.crearNegocio({ nombre: 'Sin clave', plan: 'combinada', propietario: { usuario: `rep3-${marca}`, password: 'clave-prueba' } }), /modo administrador/);

  // Solo ReaperSys cambia la dirección.
  await assert.rejects(plataforma.actualizarNegocio(otro.id, { tiendaSlug: web.slug }), { status: 409 });
  await assert.rejects(plataforma.actualizarNegocio(otro.id, { tiendaSlug: 'admin' }), { status: 400 });
  await assert.rejects(plataforma.actualizarNegocio(solo.id, { tiendaSlug: `x-${marca}` }), { status: 400 });
  assert.equal((await plataforma.actualizarNegocio(otro.id, { tiendaSlug: `nueva-${marca}` })).tiendaSlug, `nueva-${marca}`);
  assert.equal((await pedir('GET', `/public/stores/nueva-${marca}`)).datos.slug, `nueva-${marca}`);
  assert.equal((await pedir('GET', `/public/stores/${otro.slug}`)).estado, 404);
});

test('permisos por plan: cada sesión solo abre su panel', opciones, async () => {
  const { a, solo, web, web2 } = negocios;
  const entrar = (n, clave, password = 'clave-prueba') => pedir('POST', `/tienda-admin/${n.slug}/login`, { cuerpo: { usuario: `${clave}-${marca}`, password } });
  const pos403 = await pedir('POST', '/auth/login', { cuerpo: { usuario: `web-${marca}`, password: 'clave-prueba' } });
  assert.deepEqual([pos403.estado, pos403.datos.codigo, pos403.datos.administracion, pos403.datos.token], [403, 'usa_tienda', `/tienda/${web.slug}/admin`, undefined]);
  assert.equal((await pedir('POST', '/auth/login', { cuerpo: { usuario: `web-${marca}`, password: 'otra-clave' } })).datos.codigo, undefined, 'sin la contraseña no se revela el plan');
  assert.deepEqual([(await entrar(a, 'a')).datos.codigo, (await entrar(solo, 'solo')).datos.codigo], ['usa_pos', 'usa_pos']);
  assert.equal((await entrar(web, 'web', 'mala-clave')).estado, 401);
  const ajena = await entrar(web2, 'web');
  assert.deepEqual([ajena.estado, ajena.datos.token], [401, undefined], 'la cuenta de otra tienda no entra');
  assert.equal((await pedir('GET', `/tienda-admin/${a.slug}/acceso`)).datos.tipo, 'pos');
  assert.equal((await pedir('GET', `/tienda-admin/${web.slug}/acceso`)).datos.tipo, 'tienda');
  assert.equal((await pedir('GET', `/tienda-admin/no-existe-${marca}/acceso`)).estado, 404);

  // El token del panel no abre el POS, ni al revés, ni sirve en otra tienda.
  for (const r of ['/productos', '/ventas', '/pedidos', '/tienda', '/auth/me', '/clientes', '/config-ticket']) assert.equal((await pedir('GET', r, { token: web.panel })).estado, 401, r);
  for (const r of ['inicio', 'productos', 'categorias', 'apariencia', 'datos']) {
    assert.equal((await pedir('GET', `/tienda-admin/${web.slug}/${r}`, { token: web.panel })).estado, 200, r);
    for (const token of [undefined, a.admin, solo.admin, web2.panel]) assert.equal((await pedir('GET', `/tienda-admin/${web.slug}/${r}`, { token })).estado, 401, r);
  }

  // Una sesión del POS abierta deja de servir si el negocio pasa a Tienda virtual, y la del panel si pasa a Combinada.
  await pos.plataforma.actualizarNegocio(solo.id, { plan: 'tienda' });
  for (const [m, r] of [['GET', '/productos'], ['GET', '/ventas'], ['POST', '/pedidos'], ['GET', '/nominas'], ['GET', '/auth/me'], ['GET', '/tienda']]) {
    const x = await pedir(m, r, { token: solo.admin, ...(m === 'POST' ? { cuerpo: {} } : {}) });
    assert.deepEqual([x.estado, x.datos.codigo], [403, 'usa_tienda'], r);
  }
  assert.equal((await entrar({ slug: solo.slug }, 'solo')).estado, 200, 'al cambiar de plan estrena su tienda');
  await pos.plataforma.actualizarNegocio(solo.id, { plan: 'pos' });
  assert.equal((await pedir('GET', `/public/stores/${solo.slug}`)).estado, 404);
  await pos.plataforma.actualizarNegocio(web2.id, { plan: 'combinada' });
  assert.equal((await pedir('GET', `/tienda-admin/${web2.slug}/productos`, { token: web2.panel })).datos.codigo, 'usa_pos');
  await pos.plataforma.actualizarNegocio(web2.id, { plan: 'tienda' });

  // Un empleado no entra, y cambiar la contraseña cierra la sesión abierta.
  await pos.plataforma.crearCuenta(web2.id, { usuario: `emp-${marca}`, password: 'clave-prueba', rol: 'empleado' });
  assert.equal((await entrar(web2, 'emp')).estado, 403);
  const [cuenta] = await pos.plataforma.listarCuentas(web2.id, { rol: 'propietario' });
  await pos.plataforma.actualizarCuenta(cuenta.id, { password: 'clave-nueva' });
  assert.equal((await pedir('GET', `/tienda-admin/${web2.slug}/inicio`, { token: web2.panel })).estado, 401);
  web2.panel = (await entrar(web2, 'web2', 'clave-nueva')).datos.token;
  await pos.plataforma.actualizarNegocio(web2.id, { estado: 'suspendido' });
  assert.equal((await pedir('GET', `/tienda-admin/${web2.slug}/inicio`, { token: web2.panel })).estado, 401);
  await pos.plataforma.actualizarNegocio(web2.id, { estado: 'activo' });
});

test('panel de la tienda: productos sin inventario, fotos, etiquetas y precio anterior', opciones, async () => {
  const { web, web2 } = negocios;
  const panel = (m, r, cuerpo, n = web, tipo) => pedir(m, `/tienda-admin/${n.slug}/${r}`, { token: n.panel, cuerpo, tipo });
  const foto = async () => (await panel('POST', 'imagenes', JPEG, web, 'image/jpeg')).datos.id;
  assert.equal((await panel('POST', 'imagenes', Buffer.from('<svg onload=alert(1)></svg>'), web, 'image/png')).estado, 400, 'el tipo se revisa por contenido');
  const imagenes = [{ detalle: await foto(), miniatura: await foto() }];
  const nuevo = await panel('POST', 'productos', {
    nombre: 'Tenis urbano', precio: 1650, precioAnterior: 1890, etiqueta: 'Oferta', categoria: 'Tenis', imagenes, stock: 99, costo: 5, proveedorId: 1,
    tallas: ['25', '26'], colores: [{ nombre: 'Negro', hex: '#1F1F1F' }],
  });
  assert.equal(nuevo.estado, 201, JSON.stringify(nuevo.datos));
  const id = nuevo.datos.id;
  for (const k of ['stock', 'costo', 'proveedorId', 'codigo', 'stockMinimo']) assert.ok(!(k in nuevo.datos), k);
  const guardado = await mongoose.connection.getClient().db(`pos_${web.slug.replace(/-/g, '_')}`).collection('productos').findOne({ id });
  assert.deepEqual([guardado.stock, guardado.costo], [0, 0], 'la existencia y el costo enviados se ignoran');

  const publico = async () => (await pedir('GET', `/public/stores/${web.slug}/products/${id}`)).datos;
  let p = await publico();
  assert.deepEqual([p.precio, p.precioAnterior, p.etiqueta, p.existencia], [1650, 1890, 'Oferta', null]);
  assert.deepEqual(p.opciones.map((g) => [g.etiqueta, g.opciones.length]), [['Talla', 2], ['Color', 1]]);
  assert.equal((await comprar(web, [{ id, cantidad: 1 }])).estado, 403, 'nunca vende en línea');

  assert.match((await panel('PUT', `productos/${id}`, { precioAnterior: 100 })).datos.error, /mayor/);
  assert.equal((await panel('PUT', `productos/${id}`, { etiqueta: 'Remate' })).estado, 400);
  assert.equal((await panel('PUT', `productos/${id}`, { colores: [{ nombre: 'X', hex: 'red' }] })).estado, 400);
  assert.equal((await panel('PUT', `productos/${id}`, { imagenes: Array(7).fill(imagenes[0]) })).estado, 400);
  assert.equal((await panel('POST', 'productos', { nombre: 'Sin precio' })).estado, 400);
  await panel('PUT', `productos/${id}`, { precioAnterior: null, tallas: [] });
  p = await publico();
  assert.deepEqual([p.precioAnterior, p.opciones.map((g) => g.etiqueta)], [null, ['Color']]);
  await panel('PUT', `productos/${id}`, { visible: false });
  assert.equal((await pedir('GET', `/public/stores/${web.slug}/products/${id}`)).estado, 404);

  // Otra tienda no alcanza este producto.
  assert.equal((await panel('GET', 'productos', undefined, web2)).datos.length, 0);
  assert.equal((await panel('PUT', `productos/${id}`, { nombre: 'Robado' }, web2)).estado, 404);
  assert.equal((await panel('DELETE', `productos/${id}`, undefined, web2)).estado, 404);

  const imp = await panel('POST', 'productos/importar', { filas: [{ nombre: 'Bota', precio: '2490', categoria: 'Botas', etiqueta: 'más vendido' }, { nombre: 'Mala', precio: 'abc' }, { nombre: 'TENIS URBANO', precio: 1500, visible: true }] });
  assert.deepEqual([imp.datos.creados, imp.datos.actualizados, imp.datos.errores.map((e) => e.fila)], [1, 1, [1]]);
  const lista = (await panel('GET', 'productos')).datos;
  assert.deepEqual([lista.length, lista.find((x) => x.id === id).imagenes.length], [2, 1], 'actualizar desde el archivo conserva las fotos');
  assert.equal((await panel('DELETE', `productos/${id}`)).estado, 204);
  assert.equal((await pedir('GET', `/public/images/${web.id}/${imagenes[0].detalle}`)).estado, 404);
});

test('panel de la tienda: categorías, apariencia, datos y métricas', opciones, async () => {
  const { web } = negocios;
  const panel = (m, r, cuerpo) => pedir(m, `/tienda-admin/${web.slug}/${r}`, { token: web.panel, cuerpo });
  const tienda = async () => (await pedir('GET', `/public/stores/${web.slug}`)).datos;
  const alta = async (nombre, categoria) => (await panel('POST', 'productos', { nombre, categoria, precio: 10 })).datos.id;
  const [z] = [await alta('Z', 'Zuecos'), await alta('A', 'Alpargatas')];
  await panel('PUT', 'categorias', { orden: ['Zuecos', 'Botas', 'Alpargatas', 'No existe'] });
  assert.deepEqual((await tienda()).categorias, ['Zuecos', 'Botas', 'Alpargatas']);
  assert.equal((await panel('POST', 'categorias', { nombre: 'zuecos' })).estado, 409);
  assert.equal((await panel('DELETE', 'categorias/Zuecos')).estado, 409);
  assert.equal((await panel('PUT', 'categorias/Zuecos', { nombre: 'Botas' })).estado, 409);
  await panel('PUT', 'categorias/Zuecos', { nombre: 'Suecos' });
  assert.deepEqual((await tienda()).categorias, ['Suecos', 'Botas', 'Alpargatas']);
  await panel('POST', 'categorias', { nombre: 'Vacía' });
  assert.ok((await panel('GET', 'categorias')).datos.some((c) => c.nombre === 'Vacía' && c.productos === 0));
  assert.equal((await panel('DELETE', 'categorias/Vac%C3%ADa')).estado, 200);

  const ap = await panel('PUT', 'apariencia', { theme: 'oscuro', mode: 'pos', showStock: true, enabled: false });
  assert.deepEqual([ap.datos.pendientes, (await tienda()).theme], [true, 'claro']);
  assert.equal((await panel('POST', 'apariencia/publicar', {})).datos.pendientes, false);
  const t = await tienda();
  assert.deepEqual([t.theme, t.mode, t.vende, t.showStock], ['oscuro', 'catalogo', false, false]);

  assert.match((await panel('PUT', 'datos', { contacto: { instagram: '@zapos' } })).datos.error, /WhatsApp/);
  assert.equal((await panel('PUT', 'datos', { contacto: { whatsapp: '8100000000', instagram: 'javascript:alert(1)' } })).estado, 400);
  const d = await panel('PUT', 'datos', { slug: 'otra', marca: { nombre: 'Zapos' }, contacto: { whatsapp: '81 0000 0000', instagram: 'https://www.instagram.com/zapos.mx/?hl=es', facebook: 'facebook.com/zapos', correoAvisos: 'x@x.mx' } });
  assert.equal(d.estado, 200, JSON.stringify(d.datos));
  const pub = await tienda();
  assert.deepEqual([pub.slug, pub.marca.nombre, pub.contacto.whatsapp, pub.contacto.instagram, pub.contacto.facebook], [web.slug, 'Zapos', '528100000000', 'zapos.mx', 'zapos']);
  assert.equal((await panel('GET', 'apariencia')).datos.pendientes, false, 'guardar los datos no deja cambios de apariencia pendientes');

  const evento = (cuerpo, q = '') => pedir('POST', `/public/stores/${web.slug}/events${q}`, { cuerpo });
  await Promise.all([1, 2, 3].map(() => evento({ tipo: 'visita' })));
  assert.equal((await evento({ tipo: 'consulta', productoId: z })).estado, 204);
  assert.equal((await evento({ tipo: 'consulta', productoId: 9999 })).estado, 400);
  assert.equal((await evento({ tipo: 'otro' })).estado, 400);
  const vp = (await panel('POST', 'vista-previa')).datos.token;
  await evento({ tipo: 'visita' }, `?preview=${vp}`);
  const inicio = (await panel('GET', 'inicio')).datos;
  assert.deepEqual([inicio.visitas, inicio.consultas, inicio.masConsultados.map((p) => p.id)], [3, 1, [z]]);
  assert.deepEqual(inicio.pasos, { logo: false, productos: false, estilo: true, whatsapp: true, redes: true });
  assert.equal(inicio.url, `https://sitio.prueba/tienda/${web.slug}`);
  const muchas = [];
  for (let i = 0; i < 42; i++) muchas.push((await fetch(`${base}/public/stores/${web.slug}/events`, { method: 'POST', headers: { 'x-prueba-ip': '10.8.8.8', 'Content-Type': 'application/json' }, body: '{"tipo":"otro"}' })).status);
  assert.equal(muchas.at(-1), 429);
});

test('migración: da dirección a las tiendas anteriores sin publicar las que no lo estaban', opciones, async () => {
  const { a, web } = negocios;
  const col = mongoose.connection.getClient().db(process.env.POS_PLATAFORMA_DB_NAME).collection('negocios');
  await col.updateMany({ id: { $in: [a.id, web.id] } }, { $unset: { tiendaSlug: 1 } });
  await pos.plataforma.migrarTiendas();
  await pos.plataforma.migrarTiendas();
  for (const n of [a, web]) assert.equal((await pos.plataforma.obtenerNegocio(n.id)).tiendaSlug, n.slug);
  assert.equal((await pedir('GET', `/public/stores/${web.slug}`)).estado, 200);
});

test('límite de pedidos por IP', opciones, async () => {
  const r = [];
  for (let i = 0; i < 17; i++) r.push((await fetch(`${base}/public/stores/${negocios.a.slug}/orders`, { method: 'POST', headers: { 'x-prueba-ip': '10.9.9.9' } })).status);
  assert.equal(r.at(-1), 429);
  assert.notEqual(r[0], 429);
});
