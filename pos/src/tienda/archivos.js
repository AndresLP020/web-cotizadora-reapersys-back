import mongoose from '../mongoose.js';
import { contextoActual } from '../contexto.js';
import { HttpError } from '../utils.js';

/** Archivos de la tienda en la base del propio negocio (GridFS). */
export const PUBLICOS = 'tiendaImagenes';
/** Comprobantes y recetas: solo se leen con un enlace firmado de corta duración. */
export const PRIVADOS = 'tiendaPrivados';

const { GridFSBucket, ObjectId } = mongoose.mongo;
const bucket = (nombre) => new GridFSBucket(contextoActual().conexion.db, { bucketName: nombre });

/** Tipo real por los primeros bytes; nunca se confía en el que declara el navegador. */
export function tipoReal(b) {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (b.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

export async function guardarArchivo(nombreBucket, contenido, { pdf = false } = {}) {
  if (!Buffer.isBuffer(contenido) || contenido.length === 0) throw new HttpError(400, 'Adjunta un archivo.');
  const tipo = tipoReal(contenido);
  if (!tipo || (tipo === 'application/pdf' && !pdf)) {
    throw new HttpError(400, pdf ? 'El archivo debe ser una foto (JPEG, PNG o WebP) o un PDF.' : 'La imagen debe ser JPEG, PNG o WebP.');
  }
  const flujo = bucket(nombreBucket).openUploadStream('archivo', { metadata: { tipo } });
  await new Promise((resolver, rechazar) => {
    flujo.once('finish', resolver);
    flujo.once('error', rechazar);
    flujo.end(contenido);
  });
  return { archivoId: String(flujo.id), tipo };
}

export async function leerArchivo(nombreBucket, id) {
  if (!/^[a-f0-9]{24}$/.test(String(id))) return null;
  const b = bucket(nombreBucket);
  const [info] = await b.find({ _id: new ObjectId(String(id)) }).toArray();
  if (!info) return null;
  const partes = [];
  for await (const p of b.openDownloadStream(info._id)) partes.push(p);
  return { tipo: info.metadata?.tipo || 'application/octet-stream', contenido: Buffer.concat(partes) };
}

export async function borrarArchivos(nombreBucket, ids) {
  for (const id of ids) {
    if (/^[a-f0-9]{24}$/.test(String(id))) await bucket(nombreBucket).delete(new ObjectId(String(id))).catch(() => undefined);
  }
}
