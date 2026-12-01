/* Stockage des vidéos : n'importe quel stockage compatible S3 (Cloudflare R2, Backblaze B2, AWS S3, Supabase Storage…).
   Aucune dépendance : les liens signés sont fabriqués ici (signature AWS v4 « presigned URL »).
   Le serveur Render ne reçoit JAMAIS les vidéos : le navigateur les envoie directement au stockage avec un lien signé valable 10 minutes.

   Variables d'environnement :
     S3_ENDPOINT          ex. https://<ID_COMPTE>.r2.cloudflarestorage.com
     S3_BUCKET            nom du bucket
     S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY
     S3_PUBLIC_URL        adresse publique de lecture du bucket (ex. https://pub-xxxx.r2.dev ou ton domaine)
     S3_REGION            "auto" par défaut (R2) ; ex. eu-west-3 pour AWS
     S3_PATH_STYLE        "true" par défaut ; mets "false" pour AWS S3 (adresses de type bucket.s3.amazonaws.com) */

const crypto = require('crypto');

const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const sha256 = (d) => crypto.createHash('sha256').update(d).digest('hex');
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = (p) => p.split('/').map(enc).join('/');

const env = () => ({
  endpoint: (process.env.S3_ENDPOINT || '').replace(/\/+$/, ''),
  bucket: process.env.S3_BUCKET || '',
  accessKey: process.env.S3_ACCESS_KEY_ID || '',
  secret: process.env.S3_SECRET_ACCESS_KEY || '',
  region: process.env.S3_REGION || 'auto',
  pathStyle: process.env.S3_PATH_STYLE !== 'false',
  publicUrl: (process.env.S3_PUBLIC_URL || '').replace(/\/+$/, '')
});

const configured = () => { const c = env(); return !!(c.endpoint && c.bucket && c.accessKey && c.secret && c.publicUrl); };

/** Lien signé (PUT pour envoyer, HEAD pour vérifier, DELETE pour supprimer). `cfg` et `now` servent aux tests. */
function presign(method, key, { expires = 600, cfg = env(), now = new Date() } = {}) {
  const u = new URL(cfg.endpoint);
  const host = cfg.pathStyle ? u.host : cfg.bucket + '.' + u.host;
  const base = u.pathname.replace(/\/+$/, ''); // certaines adresses ont un chemin (ex. https://xxx.supabase.co/storage/v1/s3)
  const uri = cfg.pathStyle ? base + '/' + enc(cfg.bucket) + '/' + encPath(key) : base + '/' + encPath(key);
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${cfg.region}/s3/aws4_request`;
  const query = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKey}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expires),
    'X-Amz-SignedHeaders': 'host'
  };
  const canonicalQuery = Object.keys(query).sort().map((k) => `${enc(k)}=${enc(query[k])}`).join('&');
  const canonical = [method, uri, canonicalQuery, `host:${host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac('AWS4' + cfg.secret, date), cfg.region), 's3'), 'aws4_request');
  const signature = hmac(signingKey, toSign).toString('hex');
  return `${u.protocol}//${host}${uri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

const presignPut = (key) => presign('PUT', key);
const publicUrl = (key) => env().publicUrl + '/' + encPath(key);

/** Taille et type de l'objet envoyé, ou null s'il n'existe pas. */
async function head(key) {
  const r = await fetch(presign('HEAD', key, { expires: 60 }), { method: 'HEAD' });
  if (r.status === 404 || r.status === 403) return null;
  if (!r.ok) throw new Error('Stockage : réponse ' + r.status);
  return { size: Number(r.headers.get('content-length')) || 0, type: (r.headers.get('content-type') || '').toLowerCase() };
}

async function remove(key) {
  const r = await fetch(presign('DELETE', key, { expires: 60 }), { method: 'DELETE' });
  if (!r.ok && r.status !== 404) throw new Error('Stockage : suppression refusée (' + r.status + ')');
}

module.exports = { configured, presign, presignPut, publicUrl, head, remove };
