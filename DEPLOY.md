# Despliegue de la API en Render (con MongoDB Atlas)

## 1. Base de datos — MongoDB Atlas

1. Crea un cluster (el plan gratuito M0 funciona) en https://cloud.mongodb.com.
2. **Database Access** → crea un usuario con contraseña (rol *Read and write to any database*).
3. **Network Access** → *Add IP Address* → `0.0.0.0/0` (Render no tiene IP fija en los planes básicos).
4. **Connect → Drivers** → copia la URL `mongodb+srv://usuario:contraseña@cluster.xxxx.mongodb.net/?retryWrites=true&w=majority`.

## 2. Servicio en Render

1. Render → **New → Blueprint** → elige este repositorio. Render lee `render.yaml`.
2. Captura las variables marcadas como manuales:

| Variable | Valor |
| --- | --- |
| `MONGODB_URI` | URL de Atlas del paso 1 |
| `EMAIL_PROVIDER` | `resend` para enviar correos reales, `simulated` mientras no tengas Resend |
| `RESEND_API_KEY` | Clave de Resend (obligatoria con `resend`) |
| `EMAIL_FROM` | Remitente con dominio verificado en Resend, p. ej. `ReaperSys <avisos@tudominio.com>` |
| `EMAIL_ADMIN_NOTIFY` | Tu correo: avisos internos y resumen diario de cobranza |

`PUBLIC_APP_URL` y `CORS_ORIGINS` ya vienen en `render.yaml` con `https://web-cotizadora-reapersys-front.vercel.app`;
si usas un dominio propio, cámbialas en Render (varios orígenes separados por coma, siempre `https://`).
`SESSION_SECRET` lo genera Render automáticamente. `TRUST_PROXY=2` ya viene configurado (proxy de Vercel + balanceador de Render).

3. Al terminar, comprueba `https://<tu-servicio>.onrender.com/api/v1/health`.

> **Plan:** `render.yaml` usa *starter* (siempre encendido). En *free* el servicio se duerme tras 15 min sin visitas:
> el primer acceso tarda ~1 min y los recordatorios de pago solo se revisan mientras está despierto.

## 3. Preparar la base de producción (una sola vez)

Desde esta carpeta en tu computadora, apuntando a Atlas (las variables de la terminal tienen prioridad sobre `.env`):

**PowerShell**
```powershell
$env:MONGODB_URI="mongodb+srv://usuario:contraseña@cluster.xxxx.mongodb.net/?retryWrites=true&w=majority"
npm run db:indexes
npm run seed
$env:ADMIN_PASSWORD="TuContraseña"; npm run user:create -- --email=tu@correo.com --name="Tu Nombre"
Remove-Item Env:MONGODB_URI, Env:ADMIN_PASSWORD
```

**Bash**
```bash
export MONGODB_URI="mongodb+srv://..."
npm run db:indexes && npm run seed
ADMIN_PASSWORD='TuContraseña' npm run user:create -- --email=tu@correo.com --name="Tu Nombre"
unset MONGODB_URI
```

- `db:indexes` crea los índices (la API no los crea sola en producción). Repítelo si una versión nueva agrega índices.
- `seed` carga el catálogo inicial; es idempotente y no sobrescribe datos existentes.

### Copiar el catálogo que editaste en local (opcional)

Si ajustaste precios, paquetes, testimonios o plantillas en tu base local, cópialos a Atlas en lugar de usar `seed`
(requiere el contenedor local encendido: `docker start reapersys-mongo`):

```bash
ATLAS_URI='mongodb+srv://usuario:contraseña@cluster.xxxx.mongodb.net/' sh scripts/migrate-to-atlas.sh
```

Copia solo configuración y catálogo (incluidas las plantillas digitales y sus imágenes); nunca clientes, cotizaciones ni usuarios.

## 4. Frontend en Vercel

Con la API arriba, en Vercel → **Settings → Environment Variables** pon `API_PROXY_TARGET=https://<tu-servicio>.onrender.com`
y `API_INTERNAL_URL=https://<tu-servicio>.onrender.com/api/v1`, y redepliega (ver `DEPLOY.md` del frontend).

## 5. Correo (Resend)

1. Cuenta en https://resend.com → **Domains** → agrega tu dominio y crea los registros DNS que indica.
2. **API Keys** → crea una clave y ponla en `RESEND_API_KEY`; cambia `EMAIL_PROVIDER` a `resend`.
3. Sin dominio verificado, Resend solo entrega a tu propio correo: los recordatorios no llegarían a tus clientes.

## 6. Punto de venta (`/api/pos`) — plataforma multi-negocio

La API del punto de venta vive en `pos/` y se monta dentro de esta misma API en `/api/pos`
(`src/pos/pos.bootstrap.ts`). No requiere otro servicio en Render.

- **Negocios (SaaS):** se administran en el panel → **Negocios POS** (`/admin/punto-de-venta`, permiso `pos:manage`:
  propietarios y administradores). Ahí se crea cada negocio con su administrador, sus usuarios y la contraseña del
  modo administrador; también se suspende el acceso. Cada negocio guarda sus datos en su propia base (`pos_<identificador>`).
- **Cuentas:** el usuario (correo o nombre de usuario) es único en toda la plataforma; al iniciar sesión el POS sabe a qué
  negocio pertenece. Los negocios y las cuentas viven en la base `POS_PLATAFORMA_DB_NAME` (`pos_plataforma`).
- **Migración del POS anterior:** la primera vez que arranca, si no hay negocios, convierte la base del POS original
  (`POS_MONGODB_DB_NAME`, o la de `POS_MONGODB_URI`) en el negocio `POS_NEGOCIO_INICIAL`: `POS_LOGIN_USER`/`POS_LOGIN_PASSWORD`
  pasan a ser su administrador, `POS_ADMIN_PASSWORD` su contraseña del modo administrador y los usuarios de Configuración sus
  cuentas. Después esas variables ya no se usan.
- **Obligatoria en producción:** `POS_AUTH_SECRET` (firma de sesiones). Ver `.env.example`.
- **Impresión directa:** `/api/pos/tickets/imprimir` solo funciona si la API corre en la PC Windows de la tienda;
  en Render el frontend usa la impresión del navegador.
- Pruebas del POS: `npm run test:pos`. Para desactivarlo: `POS_ENABLED=false`.
