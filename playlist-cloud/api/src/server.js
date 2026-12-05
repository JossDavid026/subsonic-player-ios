import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import multer from 'multer';
import { createServer } from 'node:http';
import { Pool } from 'pg';
import { WebSocketServer } from 'ws';
import { ensureListeningSchema, registerListeningRoutes } from './listening.js';
import { ensureLyricsSchema, registerLyricsRoutes } from './lyrics.js';
import { registerTvRemoteRoutes } from './tvRemote.js';

import { getClientIp } from './security/clientIp.js';
import { asyncRoutes, isUuid, securityHeaders } from './security/httpGuards.js';
import { WINDOWS, consume, rateLimiter, reset as resetBucket } from './security/rateLimit.js';

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const PLAYLIST_API_USERNAME = String(process.env.PLAYLIST_API_USERNAME || '');
const PLAYLIST_API_PASSWORD = String(process.env.PLAYLIST_API_PASSWORD || '');
const CREDENTIALS_ENC_KEY = String(process.env.CREDENTIALS_ENC_KEY || '');

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required');
}

// Última red de seguridad. `asyncRoutes` ya encamina los rechazos de las rutas
// hacia el manejador de errores, pero un fallo en un temporizador, en el pool o
// en un WebSocket sigue pudiendo escaparse, y el comportamiento por defecto de
// Node es terminar el proceso. Para un servicio expuesto a internet, registrar
// y seguir vivo es preferible a caerse ante una petición malformada.
process.on('unhandledRejection', (reason) => {
  console.error('[PlaylistAPI] unhandled rejection (proceso continúa):', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[PlaylistAPI] uncaught exception (proceso continúa):', err);
});

const pool = new Pool({
  connectionString: DATABASE_URL,
  // Sin cota, una ráfaga de peticiones abre conexiones hasta agotar
  // max_connections de Postgres y deja fuera a todo lo demás del servidor.
  max: Number(process.env.PG_POOL_MAX || 10),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});
// El pool emite 'error' en conexiones ociosas que el servidor corta; sin oyente
// eso es una excepción no capturada.
pool.on('error', (err) => {
  console.error('[PlaylistAPI] error en conexión ociosa de Postgres:', err.message);
});

const app = express();
asyncRoutes(app);
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeaders);

// `origin: true` refleja cualquier Origin. Se mantiene sólo si se pide
// explícitamente con '*'; lo normal es listar los dominios propios. Nunca se
// habilita `credentials`: la API se autentica con Bearer, no con cookies, así
// que ningún navegador debe poder adjuntar credenciales de forma automática.
const corsOrigins = CORS_ORIGIN === '*'
  ? true
  : CORS_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
if (corsOrigins === true) {
  console.warn('[PlaylistAPI] CORS_ORIGIN=* — cualquier web puede llamar a la API desde un navegador.');
}
app.use(cors({ origin: corsOrigins, credentials: false }));

app.use(express.json({ limit: '2mb' }));
const COVER_MAX_BYTES = 25 * 1024 * 1024; // 25 MB per cover
const uploadPlaylistCover = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: COVER_MAX_BYTES },
});

function handlePlaylistCoverUpload(req, res, next) {
  uploadPlaylistCover.single('cover')(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: 'cover_too_large_max_25mb',
          maxBytes: COVER_MAX_BYTES,
          maxMb: 25,
        });
      }
      return res.status(400).json({ error: err.code });
    }
    return next(err);
  });
}

const ACCOUNT_LOCK_THRESHOLD = 5;
const ACCOUNT_LOCK_MINUTES = 15;

// El contador vive ahora en `security/rateLimit.js`. `getClientIp` ya no lee
// X-Forwarded-For crudo, así que la clave ya no es falsificable por el cliente
// (ver el comentario en security/clientIp.js: con la versión anterior, además
// de saltarse el límite, se podía bloquear la cuenta de cualquiera).
function isRateLimited(req, subject) {
  return consume(`${getClientIp(req)}|${subject}`, WINDOWS.AUTH);
}

function resetRateLimitBucket(req, subject) {
  resetBucket(`${getClientIp(req)}|${subject}`);
}

function nowIso() {
  return new Date().toISOString();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function getCredentialsKey() {
  if (!CREDENTIALS_ENC_KEY) return null;
  const trimmed = CREDENTIALS_ENC_KEY.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  try {
    const b = Buffer.from(trimmed, 'base64');
    if (b.length === 32) return b;
  } catch {}
  return null;
}

function encryptCredentials(payload) {
  const key = getCredentialsKey();
  if (!key) throw new Error('credentials_encryption_key_not_configured');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf-8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    alg: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: ciphertext.toString('base64'),
  };
}

function decryptCredentials(encJson) {
  const key = getCredentialsKey();
  if (!key) throw new Error('credentials_encryption_key_not_configured');
  if (!encJson || encJson.alg !== 'aes-256-gcm') throw new Error('invalid_encrypted_payload');
  const iv = Buffer.from(String(encJson.iv || ''), 'base64');
  const tag = Buffer.from(String(encJson.tag || ''), 'base64');
  const data = Buffer.from(String(encJson.data || ''), 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
  return JSON.parse(plaintext.toString('utf-8'));
}

function verifyPassword(password, passwordHash) {
  const raw = String(passwordHash || '');
  const parts = raw.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  const expected = Buffer.from(parts[2], 'hex');
  const actual = Buffer.from(crypto.scryptSync(password, salt, 64).toString('hex'), 'hex');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

async function ensureSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS playlists (
      id UUID PRIMARY KEY,
      owner_key TEXT NOT NULL,
      name TEXT NOT NULL,
      cover_art_uri TEXT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS playlist_tracks (
      id BIGSERIAL PRIMARY KEY,
      playlist_id UUID NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      owner_key TEXT NOT NULL,
      track_index INTEGER NOT NULL,
      song_id TEXT NOT NULL,
      song_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_playlists_owner_key ON playlists(owner_key);
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_playlist_tracks_playlist_id ON playlist_tracks(playlist_id);
  `);

  await pool.query(`
    ALTER TABLE playlists
    ADD COLUMN IF NOT EXISTS song_count INTEGER NOT NULL DEFAULT 0;
  `);
  await pool.query(`
    ALTER TABLE playlists
    ADD COLUMN IF NOT EXISTS duration_seconds INTEGER NOT NULL DEFAULT 0;
  `);

  // Backfill denormalized stats once on startup for existing data.
  await pool.query(`
    UPDATE playlists p
    SET
      song_count = COALESCE(stats.song_count, 0),
      duration_seconds = COALESCE(stats.duration_seconds, 0)
    FROM (
      SELECT
        playlist_id,
        owner_key,
        COUNT(*)::INT AS song_count,
        COALESCE(SUM((song_json->>'duration')::NUMERIC), 0)::INT AS duration_seconds
      FROM playlist_tracks
      GROUP BY playlist_id, owner_key
    ) stats
    WHERE p.id = stats.playlist_id AND p.owner_key = stats.owner_key;
  `);
  await pool.query(`
    UPDATE playlists
    SET song_count = 0, duration_seconds = 0
    WHERE song_count IS NULL OR duration_seconds IS NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_users (
      id UUID PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMPTZ NULL,
      last_failed_login_at TIMESTAMPTZ NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    ALTER TABLE app_users
    ADD COLUMN IF NOT EXISTS failed_login_attempts INTEGER NOT NULL DEFAULT 0;
  `);
  await pool.query(`
    ALTER TABLE app_users
    ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL;
  `);
  await pool.query(`
    ALTER TABLE app_users
    ADD COLUMN IF NOT EXISTS last_failed_login_at TIMESTAMPTZ NULL;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
  `);

  // Las sesiones pasan a ser revocables por dispositivo: la TV tiene sesión
  // propia, así que el usuario debe poder verla y matarla sin cambiar la
  // contraseña.
  await pool.query(`
    ALTER TABLE user_sessions
      ADD COLUMN IF NOT EXISTS device_name TEXT;
  `);
  await pool.query(`
    ALTER TABLE user_sessions
      ADD COLUMN IF NOT EXISTS device_kind TEXT NOT NULL DEFAULT 'app';
  `);
  await pool.query(`
    ALTER TABLE user_sessions
      ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
  `);
  await pool.query(`
    ALTER TABLE user_sessions
      ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;
  `);

  // Emparejamiento por device code (forma de RFC 8628). La TV nunca ve la
  // contraseña de la cuenta y el teléfono ya no manda las credenciales del
  // servidor por la red local: la TV guarda un device_code que ella generó, el
  // usuario aprueba el user_code corto desde un teléfono autenticado, y la TV
  // lo canjea por una sesión propia y revocable sobre TLS.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tv_pairing_requests (
      id UUID PRIMARY KEY,
      user_code TEXT NOT NULL UNIQUE,
      device_code_hash TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      approved_user_id UUID NULL REFERENCES app_users(id) ON DELETE CASCADE,
      approved_at TIMESTAMPTZ NULL,
      denied_at TIMESTAMPTZ NULL,
      redeemed_at TIMESTAMPTZ NULL,
      poll_count INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_tv_pairing_expires ON tv_pairing_requests(expires_at);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_navidrome_credentials (
      user_id UUID PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
      enc_json JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS jam_sessions (
      id UUID PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      mode TEXT NOT NULL DEFAULT 'cloud',
      cloud_fingerprint TEXT NOT NULL,
      host_user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      host_email TEXT NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_jam_sessions_code ON jam_sessions(code);
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_jam_sessions_active ON jam_sessions(active);
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS jam_session_members (
      id BIGSERIAL PRIMARY KEY,
      session_id UUID NOT NULL REFERENCES jam_sessions(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      user_email TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'listener',
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(session_id, user_id)
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_jam_session_members_session ON jam_session_members(session_id);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS jam_session_queues (
      session_id UUID PRIMARY KEY REFERENCES jam_sessions(id) ON DELETE CASCADE,
      queue_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      current_song_id TEXT NULL,
      position_ms INTEGER NOT NULL DEFAULT 0,
      is_playing BOOLEAN NOT NULL DEFAULT FALSE,
      updated_by_user_id UUID NULL REFERENCES app_users(id) ON DELETE SET NULL,
      updated_by_email TEXT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    ALTER TABLE jam_session_queues
    ADD COLUMN IF NOT EXISTS current_song_id TEXT NULL;
  `);
  await pool.query(`
    ALTER TABLE jam_session_queues
    ADD COLUMN IF NOT EXISTS position_ms INTEGER NOT NULL DEFAULT 0;
  `);
  await pool.query(`
    ALTER TABLE jam_session_queues
    ADD COLUMN IF NOT EXISTS is_playing BOOLEAN NOT NULL DEFAULT FALSE;
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_album_favorites (
      id BIGSERIAL PRIMARY KEY,
      owner_key TEXT NOT NULL,
      album_id TEXT NOT NULL,
      album_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(owner_key, album_id)
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_uaf_owner ON user_album_favorites(owner_key);
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_artist_follows (
      id BIGSERIAL PRIMARY KEY,
      owner_key TEXT NOT NULL,
      artist_id TEXT NOT NULL,
      artist_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(owner_key, artist_id)
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_uaf_artist_owner ON user_artist_follows(owner_key);
  `);

  await ensureListeningSchema(pool);
  await ensureLyricsSchema(pool);

  /* DEVICES_SCHEMA_v1 */
  await pool.query(`
    CREATE TABLE IF NOT EXISTS devices (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      device_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      platform TEXT NOT NULL,
      capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      is_active BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, device_id)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS device_states (
      device_pk UUID PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
      current_song_json JSONB NULL,
      position_ms BIGINT NULL,
      is_playing BOOLEAN NOT NULL DEFAULT FALSE,
      queue_revision BIGINT NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS device_commands (
      id UUID PRIMARY KEY,
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      target_device_pk UUID NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
      source_device_pk UUID NULL REFERENCES devices(id) ON DELETE SET NULL,
      command TEXT NOT NULL,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      consumed_at TIMESTAMPTZ NULL
    );
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_device_commands_target_unconsumed
      ON device_commands(target_device_pk, created_at)
      WHERE consumed_at IS NULL;
  `);

}

function validateOwnerKey(value) {
  return typeof value === 'string' && value.trim().length >= 1;
}

/** Comparación en tiempo constante, para no filtrar el prefijo correcto. */
function safeEquals(a, b) {
  const bufA = Buffer.from(String(a), 'utf-8');
  const bufB = Buffer.from(String(b), 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * El Basic auth de servicio sólo vale si está configurado de verdad. Antes se
 * comparaba con `!==`, que corta en el primer byte distinto; y el valor por
 * defecto del compose era `change_me`, que se rechaza explícitamente para que
 * un despliegue sin configurar no quede abierto sin que nadie se entere.
 */
function basicAuthMatches(creds) {
  if (!PLAYLIST_API_USERNAME || !PLAYLIST_API_PASSWORD) return false;
  if (PLAYLIST_API_PASSWORD === 'change_me') {
    console.warn('[PlaylistAPI] PLAYLIST_API_PASSWORD sigue en "change_me": Basic auth deshabilitado.');
    return false;
  }
  const userOk = safeEquals(creds.username, PLAYLIST_API_USERNAME);
  const passOk = safeEquals(creds.password, PLAYLIST_API_PASSWORD);
  return userOk && passOk;
}

function parseBasicAuth(req) {
  const raw = String(req.headers.authorization || '');
  if (!raw.startsWith('Basic ')) return null;
  const token = raw.slice(6).trim();
  if (!token) return null;
  try {
    const decoded = Buffer.from(token, 'base64').toString('utf-8');
    const sep = decoded.indexOf(':');
    if (sep < 0) return null;
    return {
      username: decoded.slice(0, sep),
      password: decoded.slice(sep + 1),
    };
  } catch {
    return null;
  }
}

async function getSessionUserByBearer(req) {
  const auth = String(req.headers.authorization || '');
  if (!auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return getSessionUserByToken(token);
}

async function getSessionUserByToken(token) {
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const { rows } = await pool.query(
    `
      SELECT u.id, u.email, u.name, u.role, s.id AS session_id
      FROM user_sessions s
      JOIN app_users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > NOW()
        AND s.revoked_at IS NULL
      LIMIT 1;
    `,
    [tokenHash]
  );
  const row = rows[0];
  if (!row) return null;

  // "Última vez visto" sirve para que el usuario reconozca un dispositivo antes
  // de revocarlo. Es informativo: si la escritura falla no debe tumbar la
  // petición, por eso no se espera.
  pool
    .query(`UPDATE user_sessions SET last_seen_at = NOW() WHERE id = $1`, [row.session_id])
    .catch(() => {});

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    sessionId: row.session_id,
  };
}

async function issueSessionForUser(userId, options = {}) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessionId = crypto.randomUUID();
  const deviceKind = options.deviceKind === 'tv' ? 'tv' : 'app';
  const deviceName = String(options.deviceName || '').trim().slice(0, 80) || null;
  // La TV es un dispositivo del que uno no se acuerda: sesión larga, pero
  // revocable desde el teléfono, que es lo que hace aceptable el plazo.
  const ttlDays = deviceKind === 'tv' ? 90 : 30;

  await pool.query(
    `
      INSERT INTO user_sessions (id, user_id, token_hash, device_name, device_kind, last_seen_at, expires_at)
      VALUES ($1, $2, $3, $4, $5, NOW(), NOW() + ($6 || ' days')::interval);
    `,
    [sessionId, userId, tokenHash, deviceName, deviceKind, String(ttlDays)]
  );
  return token;
}

/**
 * Autenticación de /v1.
 *
 * El fallo grave de la versión anterior: si PLAYLIST_API_USERNAME o
 * PLAYLIST_API_PASSWORD estaban vacíos, el middleware hacía `next()` **sin
 * identidad alguna**. Como todas las rutas caen entonces en
 * `req.query.ownerKey`/`req.body.ownerKey`, cualquiera en internet podía leer y
 * escribir las playlists, favoritos y seguimientos de otro con sólo poner su
 * correo en la URL. Ahora la ausencia de configuración deniega en vez de
 * permitir: sin identidad no se pasa.
 */
app.use('/v1', rateLimiter({ scope: 'v1', ...WINDOWS.API }));

app.use('/v1', async (req, res, next) => {
  const sessionUser = await getSessionUserByBearer(req);
  if (sessionUser) {
    req.appUser = sessionUser;
    req.playlistOwnerKey = sessionUser.email;
    return next();
  }

  const creds = parseBasicAuth(req);
  if (creds && basicAuthMatches(creds)) {
    req.playlistOwnerKey = creds.username;
    return next();
  }

  res.setHeader('WWW-Authenticate', 'Basic realm="Playlist API"');
  return res.status(401).json({ error: 'unauthorized' });
});

// Todos los `:id` de esta API son UUID (playlists, sesiones, comandos).
// Postgres responde 22P02 a un UUID mal formado, y ese error es justo el que
// tumbaba el proceso; validar en un único sitio evita depender de que cada
// ruta nueva se acuerde de comprobarlo. `:deviceId` queda fuera a propósito:
// es el identificador de texto que elige el cliente, no una clave primaria.
app.param('id', (req, res, next, value) => {
  if (!isUuid(value)) return res.status(404).json({ error: 'not_found' });
  return next();
});

app.param('index', (req, res, next, value) => {
  if (!/^\d{1,6}$/.test(String(value))) return res.status(400).json({ error: 'invalid_index' });
  return next();
});

// El alta de cuenta no tenía ningún límite. `hashPassword` usa `scryptSync`,
// que bloquea el event loop: un bucle de registros es a la vez spam de cuentas
// y una denegación de servicio barata contra toda la API.
app.post('/auth/register', rateLimiter({ scope: 'register', ...WINDOWS.REGISTER }), async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const name = String(req.body?.name || '').trim();
  const password = String(req.body?.password || '');
  if (!email || !email.includes('@')) return res.status(400).json({ error: 'email is required' });
  if (!name) return res.status(400).json({ error: 'name is required' });
  if (password.length < 8) return res.status(400).json({ error: 'password must be at least 8 chars' });

  const id = crypto.randomUUID();
  const passwordHash = hashPassword(password);
  try {
    await pool.query(
      `
        INSERT INTO app_users (id, email, name, password_hash, role)
        VALUES ($1, $2, $3, $4, 'user');
      `,
      [id, email, name, passwordHash]
    );
  } catch (e) {
    if (String(e?.message || '').toLowerCase().includes('unique')) {
      return res.status(409).json({ error: 'email_already_exists' });
    }
    throw e;
  }

  const token = await issueSessionForUser(id, {
    deviceName: req.body?.deviceName,
    deviceKind: 'app',
  });
  return res.status(201).json({
    token,
    user: { id, email, name, role: 'user' },
  });
});

app.post('/auth/login', async (req, res) => {
  const email = normalizeEmail(req.body?.email);
  const password = String(req.body?.password || '');
  if (!email || !password) return res.status(400).json({ error: 'email and password are required' });
  if (isRateLimited(req, email)) {
    return res.status(429).json({ error: 'too_many_attempts_try_later' });
  }

  const { rows } = await pool.query(
    `
      SELECT id, email, name, role, password_hash, failed_login_attempts, locked_until
      FROM app_users
      WHERE email = $1
      LIMIT 1
    `,
    [email]
  );
  const user = rows[0];
  if (user?.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    return res.status(429).json({ error: 'account_locked_try_later' });
  }
  if (!user || !verifyPassword(password, user.password_hash)) {
    if (user?.id) {
      const attempts = Number(user.failed_login_attempts || 0) + 1;
      const shouldLock = attempts >= ACCOUNT_LOCK_THRESHOLD;
      await pool.query(
        `
          UPDATE app_users
          SET failed_login_attempts = $1,
              last_failed_login_at = NOW(),
              locked_until = CASE
                WHEN $2::boolean THEN NOW() + ($3 || ' minutes')::interval
                ELSE locked_until
              END,
              updated_at = NOW()
          WHERE id = $4
        `,
        [attempts, shouldLock, ACCOUNT_LOCK_MINUTES, user.id]
      );
    }
    return res.status(401).json({ error: 'invalid_credentials' });
  }
  await pool.query(
    `
      UPDATE app_users
      SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW()
      WHERE id = $1
    `,
    [user.id]
  );
  resetRateLimitBucket(req, email);
  const token = await issueSessionForUser(user.id, {
    deviceName: req.body?.deviceName,
    deviceKind: 'app',
  });
  return res.json({
    token,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  });
});

app.get('/auth/me', async (req, res) => {
  const sessionUser = await getSessionUserByBearer(req);
  if (!sessionUser) return res.status(401).json({ error: 'unauthorized' });
  return res.json({ user: sessionUser });
});

app.post('/auth/logout', async (req, res) => {
  const auth = String(req.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token) {
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      await pool.query(`DELETE FROM user_sessions WHERE token_hash = $1`, [tokenHash]);
    }
  }
  return res.status(204).send();
});

app.get('/v1/account/navidrome-credentials', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const { rows } = await pool.query(
    `SELECT enc_json FROM user_navidrome_credentials WHERE user_id = $1 LIMIT 1`,
    [req.appUser.id]
  );
  if (!rows[0]) return res.json({ credentials: null });
  try {
    const decrypted = decryptCredentials(rows[0].enc_json);
    return res.json({ credentials: decrypted });
  } catch (e) {
    if (String(e?.message || '').includes('credentials_encryption_key_not_configured')) {
      return res.status(503).json({ error: 'credentials_encryption_unavailable' });
    }
    throw e;
  }
});

app.put('/v1/account/navidrome-credentials', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const url = String(req.body?.url || '').trim();
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const useLegacyAuth = Boolean(req.body?.useLegacyAuth);
  if (!url || !username || !password) {
    return res.status(400).json({ error: 'url, username and password are required' });
  }
  try {
    const enc = encryptCredentials({ url, username, password, useLegacyAuth });
    await pool.query(
      `
        INSERT INTO user_navidrome_credentials (user_id, enc_json, updated_at)
        VALUES ($1, $2::jsonb, NOW())
        ON CONFLICT (user_id)
        DO UPDATE SET enc_json = EXCLUDED.enc_json, updated_at = NOW();
      `,
      [req.appUser.id, JSON.stringify(enc)]
    );
    return res.status(204).send();
  } catch (e) {
    if (String(e?.message || '').includes('credentials_encryption_key_not_configured')) {
      return res.status(503).json({ error: 'credentials_encryption_unavailable' });
    }
    throw e;
  }
});

app.delete('/v1/account/navidrome-credentials', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  await pool.query(`DELETE FROM user_navidrome_credentials WHERE user_id = $1`, [req.appUser.id]);
  return res.status(204).send();
});

/* ------------------------------------------------------------------ *
 * Emparejamiento de TV por device code
 *
 * Sustituye al apretón de manos por red local, en el que el teléfono enviaba
 * la contraseña de Navidrome en claro a una dirección sacada de un QR. Aquí no
 * cruza nada sensible por la red local: el QR sólo lleva un user_code corto,
 * todos los intercambios van por TLS contra esta API, y lo que acaba guardando
 * la TV es una sesión propia que el usuario puede revocar.
 * ------------------------------------------------------------------ */

const PAIRING_TTL_MINUTES = 10;
const PAIRING_POLL_INTERVAL_SECONDS = 3;
// Un sondeo cada 3 s durante 10 min son 200 peticiones; el tope deja margen a
// reintentos y a la vez acota a un cliente que machaque el endpoint.
const PAIRING_MAX_POLLS = 400;
// Sin glifos ambiguos: este código se lee en una televisión desde el sofá.
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USER_CODE_LENGTH = 8;

function generateUserCode() {
  const bytes = crypto.randomBytes(USER_CODE_LENGTH);
  let code = '';
  for (let i = 0; i < USER_CODE_LENGTH; i += 1) {
    code += USER_CODE_ALPHABET[bytes[i] % USER_CODE_ALPHABET.length];
  }
  return code;
}

function normalizeUserCode(value) {
  return String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashDeviceCode(deviceCode) {
  return crypto.createHash('sha256').update(String(deviceCode)).digest('hex');
}

function publicUser(user) {
  if (!user) return null;
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

async function purgeExpiredPairings() {
  await pool
    .query(`DELETE FROM tv_pairing_requests WHERE expires_at < NOW() - INTERVAL '1 hour'`)
    .catch(() => {});
}

// Sin autenticar a propósito: la TV todavía no tiene cuenta. Es seguro porque
// el device_code es un secreto de 32 bytes que devuelve este endpoint y nunca
// se muestra, y la petición no concede nada hasta que un usuario con sesión
// aprueba el user_code.
app.post(
  '/tv/pairing/start',
  rateLimiter({ scope: 'pairing-start', ...WINDOWS.PAIRING_START }),
  async (req, res) => {
    const deviceName = String(req.body?.deviceName || '').trim().slice(0, 80) || 'Televisión';
    await purgeExpiredPairings();

    const deviceCode = crypto.randomBytes(32).toString('hex');

    // El user_code es corto y puede colisionar; se reintenta en vez de fallar.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const userCode = generateUserCode();
      try {
        await pool.query(
          `
            INSERT INTO tv_pairing_requests (id, user_code, device_code_hash, device_name, expires_at)
            VALUES ($1, $2, $3, $4, NOW() + ($5 || ' minutes')::interval);
          `,
          [crypto.randomUUID(), userCode, hashDeviceCode(deviceCode), deviceName, String(PAIRING_TTL_MINUTES)]
        );
        return res.status(201).json({
          userCode,
          deviceCode,
          expiresInSeconds: PAIRING_TTL_MINUTES * 60,
          intervalSeconds: PAIRING_POLL_INTERVAL_SECONDS,
        });
      } catch (e) {
        if (!String(e?.message || '').toLowerCase().includes('unique')) throw e;
      }
    }
    return res.status(503).json({ error: 'could_not_allocate_code' });
  }
);

// Aquí sondea la TV. La aprobación es de un solo uso: el token se entrega una
// vez y la fila queda marcada como canjeada, así que reproducir el device_code
// no devuelve nada.
app.post(
  '/tv/pairing/poll',
  rateLimiter({ scope: 'pairing-poll', ...WINDOWS.PAIRING_POLL }),
  async (req, res) => {
    const deviceCode = String(req.body?.deviceCode || '').trim();
    if (!deviceCode) return res.status(400).json({ error: 'device_code_required' });

    const { rows } = await pool.query(
      `
        UPDATE tv_pairing_requests
        SET poll_count = poll_count + 1
        WHERE device_code_hash = $1
        RETURNING id, approved_user_id, approved_at, denied_at, redeemed_at, poll_count,
                  device_name, expires_at;
      `,
      [hashDeviceCode(deviceCode)]
    );
    const request = rows[0];
    if (!request) return res.status(404).json({ status: 'unknown' });

    if (request.poll_count > PAIRING_MAX_POLLS) {
      await pool.query(`DELETE FROM tv_pairing_requests WHERE id = $1`, [request.id]);
      return res.status(429).json({ status: 'expired' });
    }
    if (request.redeemed_at) return res.json({ status: 'expired' });
    if (request.denied_at) return res.json({ status: 'denied' });
    if (new Date(request.expires_at).getTime() <= Date.now()) return res.json({ status: 'expired' });
    if (!request.approved_user_id) return res.json({ status: 'pending' });

    // Se marca canjeada antes de emitir, para que dos sondeos simultáneos no
    // puedan ganar los dos.
    const claim = await pool.query(
      `
        UPDATE tv_pairing_requests
        SET redeemed_at = NOW()
        WHERE id = $1 AND redeemed_at IS NULL
        RETURNING approved_user_id;
      `,
      [request.id]
    );
    if (!claim.rows[0]) return res.json({ status: 'expired' });

    const userId = claim.rows[0].approved_user_id;
    const token = await issueSessionForUser(userId, {
      deviceName: request.device_name,
      deviceKind: 'tv',
    });
    const { rows: userRows } = await pool.query(
      `SELECT id, email, name, role FROM app_users WHERE id = $1 LIMIT 1`,
      [userId]
    );

    return res.json({ status: 'approved', token, user: publicUser(userRows[0]) });
  }
);

app.post('/v1/tv/pairing/approve', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const userCode = normalizeUserCode(req.body?.userCode);
  if (userCode.length !== USER_CODE_LENGTH) return res.status(400).json({ error: 'invalid_user_code' });

  // Adivinar un user_code desde una cuenta autenticada permitiría enganchar
  // *la TV del atacante* al intento de emparejamiento de un tercero, así que se
  // acota el ritmo de intentos igual que en el login.
  if (isRateLimited(req, `tv-approve:${req.appUser.id}`)) {
    return res.status(429).json({ error: 'too_many_attempts_try_later' });
  }

  const { rows } = await pool.query(
    `
      UPDATE tv_pairing_requests
      SET approved_user_id = $1, approved_at = NOW()
      WHERE user_code = $2
        AND expires_at > NOW()
        AND approved_user_id IS NULL
        AND denied_at IS NULL
        AND redeemed_at IS NULL
      RETURNING device_name;
    `,
    [req.appUser.id, userCode]
  );
  if (!rows[0]) return res.status(404).json({ error: 'code_not_found_or_expired' });

  resetRateLimitBucket(req, `tv-approve:${req.appUser.id}`);
  return res.json({ deviceName: rows[0].device_name });
});

app.post('/v1/tv/pairing/deny', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const userCode = normalizeUserCode(req.body?.userCode);
  if (userCode.length !== USER_CODE_LENGTH) return res.status(400).json({ error: 'invalid_user_code' });
  await pool.query(
    `
      UPDATE tv_pairing_requests
      SET denied_at = NOW()
      WHERE user_code = $1 AND redeemed_at IS NULL
    `,
    [userCode]
  );
  return res.status(204).send();
});

/* ---------------- Gestión de sesiones (dispositivos) ---------------- */

app.get('/v1/account/sessions', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const { rows } = await pool.query(
    `
      SELECT id, device_name, device_kind, created_at, last_seen_at, expires_at
      FROM user_sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
      ORDER BY created_at DESC;
    `,
    [req.appUser.id]
  );
  return res.json({
    sessions: rows.map((row) => ({
      id: row.id,
      deviceName: row.device_name,
      deviceKind: row.device_kind,
      createdAt: row.created_at,
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      current: row.id === req.appUser.sessionId,
    })),
  });
});

app.delete('/v1/account/sessions/:id', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'session_not_found' });
  // Acotado al user_id de quien llama: un id de sesión por sí solo nunca debe
  // bastar para revocar el dispositivo de otra persona.
  const { rowCount } = await pool.query(
    `
      UPDATE user_sessions
      SET revoked_at = NOW()
      WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
    `,
    [req.params.id, req.appUser.id]
  );
  if (!rowCount) return res.status(404).json({ error: 'session_not_found' });
  return res.status(204).send();
});

async function refreshPlaylistStats(db, playlistId, ownerKey) {
  await db.query(
    `
      UPDATE playlists p
      SET
        song_count = COALESCE(stats.song_count, 0),
        duration_seconds = COALESCE(stats.duration_seconds, 0),
        updated_at = NOW()
      FROM (
        SELECT
          COUNT(*)::INT AS song_count,
          COALESCE(SUM((song_json->>'duration')::NUMERIC), 0)::INT AS duration_seconds
        FROM playlist_tracks
        WHERE playlist_id = $1 AND owner_key = $2
      ) stats
      WHERE p.id = $1 AND p.owner_key = $2;
    `,
    [playlistId, ownerKey]
  );
}

function mapPlaylistRow(row, songCount, duration) {
  const resolvedSongCount = Number.isFinite(Number(songCount))
    ? Number(songCount)
    : Number(row?.song_count || 0);
  const resolvedDuration = Number.isFinite(Number(duration))
    ? Number(duration)
    : Number(row?.duration_seconds || 0);
  return {
    id: row.id,
    ownerKey: row.owner_key,
    name: row.name,
    coverArtUri: row.cover_art_uri,
    songCount: resolvedSongCount,
    duration: resolvedDuration,
    created: row.created_at,
    changed: row.updated_at,
  };
}

function normalizeCloudFingerprint(value) {
  return String(value || '').trim().toLowerCase();
}

function generateJamCode(length = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < length; i++) {
    const idx = crypto.randomInt(0, alphabet.length);
    out += alphabet[idx];
  }
  return out;
}

async function createUniqueJamCode() {
  for (let attempt = 0; attempt < 8; attempt++) {
    const code = generateJamCode(6);
    const existing = await pool.query(`SELECT id FROM jam_sessions WHERE code = $1 LIMIT 1`, [code]);
    if (!existing.rows[0]) return code;
  }
  return `${generateJamCode(4)}${Date.now().toString(36).toUpperCase().slice(-2)}`;
}

function mapJamSessionRow(row) {
  return {
    id: row.id,
    code: row.code,
    mode: row.mode,
    cloudFingerprint: row.cloud_fingerprint,
    hostEmail: row.host_email,
    active: Boolean(row.active),
    created: row.created_at,
    changed: row.updated_at,
  };
}

function mapJamMemberRow(row) {
  return {
    userId: row.user_id,
    email: row.user_email,
    displayName: row.display_name,
    role: row.role,
    joinedAt: row.joined_at,
    lastSeenAt: row.last_seen_at,
  };
}

function mapJamQueueRow(row) {
  const queueRaw = Array.isArray(row?.queue_json) ? row.queue_json : [];
  return {
    songs: queueRaw,
    currentSongId: row?.current_song_id || null,
    positionMs: Number(row?.position_ms || 0),
    isPlaying: Boolean(row?.is_playing),
    revision: Number(row?.revision || 1),
    updatedAt: row?.updated_at || null,
    updatedByEmail: row?.updated_by_email || null,
  };
}

const jamWsClientsBySessionId = new Map();
let jamWsHeartbeatTimer = null;

function addJamWsClient(sessionId, ws) {
  const set = jamWsClientsBySessionId.get(sessionId) || new Set();
  set.add(ws);
  jamWsClientsBySessionId.set(sessionId, set);
}

function removeJamWsClient(sessionId, ws) {
  const set = jamWsClientsBySessionId.get(sessionId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) jamWsClientsBySessionId.delete(sessionId);
}

function broadcastJamEvent(sessionId, payload) {
  const set = jamWsClientsBySessionId.get(sessionId);
  if (!set || set.size === 0) return;
  const data = JSON.stringify(payload);
  for (const ws of set) {
    try {
      if (ws.readyState === 1) ws.send(data);
    } catch {}
  }
}

/* DEVICES_HELPERS_v1 */
const deviceWsClientsByUserId = new Map();
const deviceWsByDevicePk = new Map();
const ONLINE_WINDOW_MS = 60_000;

function addDeviceWsClient(userId, ws) {
  const set = deviceWsClientsByUserId.get(userId) || new Set();
  set.add(ws);
  deviceWsClientsByUserId.set(userId, set);
}

function removeDeviceWsClient(userId, ws) {
  const set = deviceWsClientsByUserId.get(userId);
  if (set) {
    set.delete(ws);
    if (set.size === 0) deviceWsClientsByUserId.delete(userId);
  }
  if (ws.devicePk && deviceWsByDevicePk.get(ws.devicePk) === ws) {
    deviceWsByDevicePk.delete(ws.devicePk);
  }
}

function broadcastToUserDevices(userId, payload, exceptWs = null) {
  const set = deviceWsClientsByUserId.get(userId);
  if (!set) return;
  const data = JSON.stringify(payload);
  for (const ws of set) {
    if (ws === exceptWs) continue;
    try { if (ws.readyState === 1) ws.send(data); } catch {}
  }
}

function sendToDevice(devicePk, payload) {
  const ws = deviceWsByDevicePk.get(devicePk);
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(payload)); return true; } catch { return false; }
}

function isDeviceOnline(devicePk, lastSeenAt) {
  if (deviceWsByDevicePk.has(devicePk)) return true;
  if (!lastSeenAt) return false;
  return Date.now() - new Date(lastSeenAt).getTime() < ONLINE_WINDOW_MS;
}

function mapDeviceRow(row) {
  const hasState = row.current_song_json !== undefined;
  return {
    id: row.id,
    deviceId: row.device_id,
    name: row.name,
    type: row.type,
    platform: row.platform,
    capabilities: row.capabilities || {},
    lastSeenAt: row.last_seen_at,
    isActive: row.is_active,
    online: isDeviceOnline(row.id, row.last_seen_at),
    state: hasState ? {
      currentSong: row.current_song_json || null,
      positionMs: row.position_ms != null ? Number(row.position_ms) : null,
      isPlaying: !!row.is_playing,
      queueRevision: Number(row.queue_revision || 0),
      updatedAt: row.state_updated_at,
    } : null,
  };
}

async function listDevicesForUser(userId) {
  const { rows } = await pool.query(
    `SELECT d.*, s.current_song_json, s.position_ms, s.is_playing, s.queue_revision, s.updated_at AS state_updated_at
     FROM devices d
     LEFT JOIN device_states s ON s.device_pk = d.id
     WHERE d.user_id = $1
     ORDER BY d.is_active DESC, d.last_seen_at DESC NULLS LAST`,
    [userId]
  );
  return rows.map(mapDeviceRow);
}

async function emitDeviceListChanged(userId) {
  const devices = await listDevicesForUser(userId);
  const activeDeviceId = devices.find((d) => d.isActive)?.deviceId || null;
  broadcastToUserDevices(userId, { type: 'device_list', devices, activeDeviceId });
}

async function setDeviceActiveExclusive(userId, devicePk) {
  await pool.query(`UPDATE devices SET is_active = FALSE, updated_at = NOW() WHERE user_id = $1 AND id <> $2`, [userId, devicePk]);
  await pool.query(`UPDATE devices SET is_active = TRUE, updated_at = NOW() WHERE id = $1`, [devicePk]);
}

async function getDevicePkByDeviceId(userId, deviceId) {
  const { rows } = await pool.query(
    `SELECT id FROM devices WHERE user_id = $1 AND device_id = $2 LIMIT 1`,
    [userId, deviceId]
  );
  return rows[0]?.id || null;
}

async function enqueueDeviceCommand({ userId, targetDevicePk, sourceDevicePk, command, payload }) {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO device_commands (id, user_id, target_device_pk, source_device_pk, command, payload)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, userId, targetDevicePk, sourceDevicePk, command, payload || {}]
  );
  const sent = sendToDevice(targetDevicePk, {
    type: 'command',
    id,
    command,
    payload: payload || {},
    sourceDevicePk: sourceDevicePk || null,
  });
  return { id, deliveredViaWs: sent };
}

async function persistDeviceState(devicePk, state) {
  await pool.query(
    `INSERT INTO device_states (device_pk, current_song_json, position_ms, is_playing, queue_revision, updated_at)
     VALUES ($1, $2, $3, $4, COALESCE($5, 0), NOW())
     ON CONFLICT (device_pk) DO UPDATE SET
       current_song_json = EXCLUDED.current_song_json,
       position_ms = EXCLUDED.position_ms,
       is_playing = EXCLUDED.is_playing,
       queue_revision = EXCLUDED.queue_revision,
       updated_at = NOW()`,
    [
      devicePk,
      state?.currentSong || null,
      state?.positionMs != null ? Number(state.positionMs) : null,
      !!state?.isPlaying,
      state?.queueRevision != null ? Number(state.queueRevision) : 0,
    ]
  );
}


async function getJamSessionForMemberOrThrow(code, appUserId) {
  const sessionQ = await pool.query(
    `SELECT * FROM jam_sessions WHERE code = $1 AND active = TRUE LIMIT 1`,
    [code]
  );
  const session = sessionQ.rows[0];
  if (!session) return { error: { status: 404, body: { error: 'jam_session_not_found' } } };
  const membershipQ = await pool.query(
    `SELECT id, role FROM jam_session_members WHERE session_id = $1 AND user_id = $2 LIMIT 1`,
    [session.id, appUserId]
  );
  const member = membershipQ.rows[0];
  if (!member) return { error: { status: 403, body: { error: 'jam_membership_required' } } };
  return { session, member };
}

function normalizeSongs(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && s.id.trim().length > 0)
    .map((s) => ({
      ...s,
      id: String(s.id),
      duration: Number(s.duration || 0),
    }));
}

function playlistImageMimeToExt(mimeType) {
  const mime = String(mimeType || '').toLowerCase().trim();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return { mime: 'image/jpeg', ext: 'jpg' };
  if (mime === 'image/png') return { mime: 'image/png', ext: 'png' };
  if (mime === 'image/webp') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    return res.json({ ok: true, now: nowIso() });
  } catch (err) {
    return res.status(500).json({ ok: false, error: 'db_unreachable' });
  }
});

app.get('/v1/playlists', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || '');
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  const { rows } = await pool.query(
    `
      SELECT p.*
      FROM playlists p
      WHERE p.owner_key = $1
      ORDER BY p.updated_at DESC;
    `,
    [ownerKey]
  );

  return res.json({
    playlists: rows.map((r) => mapPlaylistRow(r)),
  });
});

app.post('/v1/playlists', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body.ownerKey || '');
  const name = String(req.body.name || '').trim();

  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (!name) {
    return res.status(400).json({ error: 'name is required' });
  }

  const id = crypto.randomUUID();
  const { rows } = await pool.query(
    `
      INSERT INTO playlists (id, owner_key, name)
      VALUES ($1, $2, $3)
      RETURNING *;
    `,
    [id, ownerKey, name]
  );

  return res.status(201).json({ playlist: mapPlaylistRow(rows[0]) });
});

app.get('/v1/playlists/:id', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || '');
  const playlistId = req.params.id;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }

  const p = await pool.query(
    `SELECT * FROM playlists WHERE id = $1 AND owner_key = $2 LIMIT 1`,
    [playlistId, ownerKey]
  );
  if (!p.rows[0]) {
    return res.status(404).json({ error: 'playlist_not_found' });
  }

  const t = await pool.query(
    `
      SELECT track_index, song_json
      FROM playlist_tracks
      WHERE playlist_id = $1 AND owner_key = $2
      ORDER BY track_index ASC;
    `,
    [playlistId, ownerKey]
  );

  const songs = t.rows.map((r) => r.song_json);

  return res.json({
    playlist: mapPlaylistRow(p.rows[0]),
    songs,
  });
});

app.patch('/v1/playlists/:id', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body.ownerKey || '');
  const playlistId = req.params.id;
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : undefined;
  const coverArtUri = typeof req.body.coverArtUri === 'string' ? req.body.coverArtUri : undefined;

  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (name === undefined && coverArtUri === undefined) {
    return res.status(400).json({ error: 'nothing_to_update' });
  }

  const existing = await pool.query(
    `SELECT * FROM playlists WHERE id = $1 AND owner_key = $2 LIMIT 1`,
    [playlistId, ownerKey]
  );
  if (!existing.rows[0]) {
    return res.status(404).json({ error: 'playlist_not_found' });
  }

  const nextName = name ?? existing.rows[0].name;
  const nextCoverArtUri = coverArtUri !== undefined ? coverArtUri : existing.rows[0].cover_art_uri;

  const { rows } = await pool.query(
    `
      UPDATE playlists
      SET name = $1, cover_art_uri = $2, updated_at = NOW()
      WHERE id = $3 AND owner_key = $4
      RETURNING *;
    `,
    [nextName, nextCoverArtUri, playlistId, ownerKey]
  );

  return res.json({ playlist: mapPlaylistRow(rows[0]) });
});

// Cada portada acaba guardada como data URI dentro de Postgres (hasta 25 MB
// cada una y ~33 % más al codificar en base64). Sin límite de subidas, llenar
// el disco de la base de datos es cuestión de un bucle.
const coverUploadLimiter = rateLimiter({ scope: 'cover-upload', ...WINDOWS.UPLOAD });

app.post('/v1/playlists/:id/cover', coverUploadLimiter, handlePlaylistCoverUpload, async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body?.ownerKey || '');
  const playlistId = req.params.id;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }

  const file = req.file;
  if (!file?.buffer?.length) {
    return res.status(400).json({ error: 'cover_file_required' });
  }

  const mimeInfo = playlistImageMimeToExt(file.mimetype);
  if (!mimeInfo) {
    return res.status(400).json({ error: 'unsupported_image_type' });
  }

  const existing = await pool.query(
    `SELECT * FROM playlists WHERE id = $1 AND owner_key = $2 LIMIT 1`,
    [playlistId, ownerKey]
  );
  if (!existing.rows[0]) {
    return res.status(404).json({ error: 'playlist_not_found' });
  }

  const base64 = file.buffer.toString('base64');
  const coverArtUri = `data:${mimeInfo.mime};base64,${base64}`;
  const { rows } = await pool.query(
    `
      UPDATE playlists
      SET cover_art_uri = $1, updated_at = NOW()
      WHERE id = $2 AND owner_key = $3
      RETURNING *;
    `,
    [coverArtUri, playlistId, ownerKey]
  );

  return res.json({ playlist: mapPlaylistRow(rows[0]) });
});

app.delete('/v1/playlists/:id', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || req.body?.ownerKey || '');
  const playlistId = req.params.id;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }

  const result = await pool.query(
    `DELETE FROM playlists WHERE id = $1 AND owner_key = $2`,
    [playlistId, ownerKey]
  );

  if (result.rowCount === 0) {
    return res.status(404).json({ error: 'playlist_not_found' });
  }
  return res.status(204).send();
});

app.post('/v1/playlists/:id/tracks', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body.ownerKey || '');
  const playlistId = req.params.id;
  const songs = normalizeSongs(req.body.songs);

  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (songs.length === 0) {
    return res.status(400).json({ error: 'songs is required' });
  }

  const p = await pool.query(
    `SELECT * FROM playlists WHERE id = $1 AND owner_key = $2 LIMIT 1`,
    [playlistId, ownerKey]
  );
  if (!p.rows[0]) {
    return res.status(404).json({ error: 'playlist_not_found' });
  }

  const existing = await pool.query(
    `
      SELECT song_id FROM playlist_tracks
      WHERE playlist_id = $1 AND owner_key = $2;
    `,
    [playlistId, ownerKey]
  );
  const existingIds = new Set(existing.rows.map((r) => r.song_id));
  const newSongs = songs.filter((s) => !existingIds.has(s.id));
  if (newSongs.length === 0) {
    return res.json({ added: 0 });
  }

  const maxRow = await pool.query(
    `
      SELECT COALESCE(MAX(track_index), -1) AS max_index
      FROM playlist_tracks
      WHERE playlist_id = $1 AND owner_key = $2;
    `,
    [playlistId, ownerKey]
  );
  let nextIndex = Number(maxRow.rows[0].max_index) + 1;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const s of newSongs) {
      await client.query(
        `
          INSERT INTO playlist_tracks (playlist_id, owner_key, track_index, song_id, song_json)
          VALUES ($1, $2, $3, $4, $5::jsonb);
        `,
        [playlistId, ownerKey, nextIndex, s.id, JSON.stringify(s)]
      );
      nextIndex++;
    }
    await refreshPlaylistStats(client, playlistId, ownerKey);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  return res.json({ added: newSongs.length });
});

// ── Favoritos / seguir (mismo ownerKey y auth que playlists; pensado para Tidal + app móvil) ──

function mapAlbumJson(row) {
  return row.album_json;
}

function mapArtistJson(row) {
  return row.artist_json;
}

app.get('/v1/favorites/albums', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || '');
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  const { rows } = await pool.query(
    `
      SELECT album_json
      FROM user_album_favorites
      WHERE owner_key = $1
      ORDER BY created_at DESC;
    `,
    [ownerKey]
  );
  return res.json({ albums: rows.map(mapAlbumJson) });
});

app.post('/v1/favorites/albums', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body.ownerKey || '');
  const album = req.body.album;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (!album || typeof album !== 'object' || !String(album.id || '').trim()) {
    return res.status(400).json({ error: 'album with id is required' });
  }
  const albumId = String(album.id);
  await pool.query(
    `
      INSERT INTO user_album_favorites (owner_key, album_id, album_json)
      VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (owner_key, album_id)
      DO UPDATE SET album_json = EXCLUDED.album_json;
    `,
    [ownerKey, albumId, JSON.stringify(album)]
  );
  return res.status(201).json({ ok: true, albumId });
});

app.delete('/v1/favorites/albums/:albumId', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || req.body?.ownerKey || '');
  const albumId = req.params.albumId;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  const result = await pool.query(
    `DELETE FROM user_album_favorites WHERE owner_key = $1 AND album_id = $2`,
    [ownerKey, albumId]
  );
  if (result.rowCount === 0) {
    return res.status(404).json({ error: 'favorite_not_found' });
  }
  return res.status(204).send();
});

app.get('/v1/follows/artists', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || '');
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  const { rows } = await pool.query(
    `
      SELECT artist_json
      FROM user_artist_follows
      WHERE owner_key = $1
      ORDER BY created_at DESC;
    `,
    [ownerKey]
  );
  return res.json({ artists: rows.map(mapArtistJson) });
});

app.post('/v1/follows/artists', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.body.ownerKey || '');
  const artist = req.body.artist;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (!artist || typeof artist !== 'object' || !String(artist.id || '').trim()) {
    return res.status(400).json({ error: 'artist with id is required' });
  }
  const artistId = String(artist.id);
  await pool.query(
    `
      INSERT INTO user_artist_follows (owner_key, artist_id, artist_json)
      VALUES ($1, $2, $3::jsonb)
      ON CONFLICT (owner_key, artist_id)
      DO UPDATE SET artist_json = EXCLUDED.artist_json;
    `,
    [ownerKey, artistId, JSON.stringify(artist)]
  );
  return res.status(201).json({ ok: true, artistId });
});

app.delete('/v1/follows/artists/:artistId', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || req.body?.ownerKey || '');
  const artistId = req.params.artistId;
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  const result = await pool.query(
    `DELETE FROM user_artist_follows WHERE owner_key = $1 AND artist_id = $2`,
    [ownerKey, artistId]
  );
  if (result.rowCount === 0) {
    return res.status(404).json({ error: 'follow_not_found' });
  }
  return res.status(204).send();
});

// ── Jam (MVP v1): create/join session with same-cloud guard for Navidrome ──

app.post('/v1/jam/sessions', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const mode = String(req.body?.mode || 'cloud').trim().toLowerCase();
  const cloudFingerprint = normalizeCloudFingerprint(req.body?.cloudFingerprint);
  const displayName = String(req.body?.displayName || req.appUser.name || req.appUser.email || '')
    .trim()
    .slice(0, 80);

  if (mode !== 'cloud') {
    return res.status(400).json({ error: 'jam_mode_not_supported_yet' });
  }
  if (cloudFingerprint.length < 8) {
    return res.status(400).json({ error: 'cloudFingerprint is required' });
  }

  const code = await createUniqueJamCode();
  const sessionId = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const sessionInsert = await client.query(
      `
        INSERT INTO jam_sessions (id, code, mode, cloud_fingerprint, host_user_id, host_email, active)
        VALUES ($1, $2, $3, $4, $5, $6, TRUE)
        RETURNING *;
      `,
      [sessionId, code, mode, cloudFingerprint, req.appUser.id, req.appUser.email]
    );
    await client.query(
      `
        INSERT INTO jam_session_members (session_id, user_id, user_email, display_name, role)
        VALUES ($1, $2, $3, $4, 'host')
        ON CONFLICT (session_id, user_id)
        DO UPDATE SET
          display_name = EXCLUDED.display_name,
          role = 'host',
          last_seen_at = NOW();
      `,
      [sessionId, req.appUser.id, req.appUser.email, displayName || req.appUser.email]
    );
    await client.query('COMMIT');
    return res.status(201).json({ session: mapJamSessionRow(sessionInsert.rows[0]) });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

app.post('/v1/jam/sessions/:code/join', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const code = String(req.params.code || '').trim().toUpperCase();
  const cloudFingerprint = normalizeCloudFingerprint(req.body?.cloudFingerprint);
  const displayName = String(req.body?.displayName || req.appUser.name || req.appUser.email || '')
    .trim()
    .slice(0, 80);

  if (!code) return res.status(400).json({ error: 'code is required' });
  if (cloudFingerprint.length < 8) {
    return res.status(400).json({ error: 'cloudFingerprint is required' });
  }

  const sessionQ = await pool.query(
    `SELECT * FROM jam_sessions WHERE code = $1 AND active = TRUE LIMIT 1`,
    [code]
  );
  const session = sessionQ.rows[0];
  if (!session) return res.status(404).json({ error: 'jam_session_not_found' });
  if (session.mode !== 'cloud') return res.status(400).json({ error: 'jam_mode_not_supported_yet' });
  if (normalizeCloudFingerprint(session.cloud_fingerprint) !== cloudFingerprint) {
    return res.status(409).json({ error: 'cloud_mismatch' });
  }

  await pool.query(
    `
      INSERT INTO jam_session_members (session_id, user_id, user_email, display_name, role)
      VALUES ($1, $2, $3, $4, 'listener')
      ON CONFLICT (session_id, user_id)
      DO UPDATE SET
        display_name = EXCLUDED.display_name,
        last_seen_at = NOW();
    `,
    [session.id, req.appUser.id, req.appUser.email, displayName || req.appUser.email]
  );

  const membersQ = await pool.query(
    `
      SELECT user_id, user_email, display_name, role, joined_at, last_seen_at
      FROM jam_session_members
      WHERE session_id = $1
      ORDER BY joined_at ASC;
    `,
    [session.id]
  );
  return res.json({
    session: mapJamSessionRow(session),
    members: membersQ.rows.map(mapJamMemberRow),
  });
});

app.get('/v1/jam/sessions/:code', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'code is required' });

  const sessionQ = await pool.query(
    `SELECT * FROM jam_sessions WHERE code = $1 AND active = TRUE LIMIT 1`,
    [code]
  );
  const session = sessionQ.rows[0];
  if (!session) return res.status(404).json({ error: 'jam_session_not_found' });

  const membershipQ = await pool.query(
    `SELECT id FROM jam_session_members WHERE session_id = $1 AND user_id = $2 LIMIT 1`,
    [session.id, req.appUser.id]
  );
  if (!membershipQ.rows[0]) return res.status(403).json({ error: 'jam_membership_required' });

  const membersQ = await pool.query(
    `
      SELECT user_id, user_email, display_name, role, joined_at, last_seen_at
      FROM jam_session_members
      WHERE session_id = $1
      ORDER BY joined_at ASC;
    `,
    [session.id]
  );
  return res.json({
    session: mapJamSessionRow(session),
    members: membersQ.rows.map(mapJamMemberRow),
  });
});

app.get('/v1/jam/sessions/:code/queue', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'code is required' });

  const guard = await getJamSessionForMemberOrThrow(code, req.appUser.id);
  if (guard.error) return res.status(guard.error.status).json(guard.error.body);
  const session = guard.session;

  const q = await pool.query(`SELECT * FROM jam_session_queues WHERE session_id = $1 LIMIT 1`, [session.id]);
  if (!q.rows[0]) {
    return res.json({ queue: { songs: [], revision: 1, updatedAt: null, updatedByEmail: null } });
  }
  return res.json({ queue: mapJamQueueRow(q.rows[0]) });
});

app.put('/v1/jam/sessions/:code/queue', async (req, res) => {
  if (!req.appUser?.id) return res.status(401).json({ error: 'session_required' });
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'code is required' });

  const guard = await getJamSessionForMemberOrThrow(code, req.appUser.id);
  if (guard.error) return res.status(guard.error.status).json(guard.error.body);
  const session = guard.session;
  const member = guard.member;
  if (member?.role !== 'host') {
    return res.status(403).json({ error: 'jam_host_required' });
  }

  const songs = normalizeSongs(req.body?.songs);
  const currentSongIdRaw = req.body?.currentSongId;
  const currentSongId = typeof currentSongIdRaw === 'string' && currentSongIdRaw.trim().length > 0
    ? String(currentSongIdRaw).trim()
    : null;
  const positionMsRaw = Number(req.body?.positionMs || 0);
  const positionMs = Number.isFinite(positionMsRaw) ? Math.max(0, Math.floor(positionMsRaw)) : 0;
  const isPlaying = Boolean(req.body?.isPlaying);
  const upsert = await pool.query(
    `
      INSERT INTO jam_session_queues (
        session_id, queue_json, current_song_id, position_ms, is_playing,
        updated_by_user_id, updated_by_email, revision, updated_at
      )
      VALUES ($1, $2::jsonb, $3, $4, $5, $6, $7, 1, NOW())
      ON CONFLICT (session_id)
      DO UPDATE SET
        queue_json = EXCLUDED.queue_json,
        current_song_id = EXCLUDED.current_song_id,
        position_ms = EXCLUDED.position_ms,
        is_playing = EXCLUDED.is_playing,
        updated_by_user_id = EXCLUDED.updated_by_user_id,
        updated_by_email = EXCLUDED.updated_by_email,
        revision = jam_session_queues.revision + 1,
        updated_at = NOW()
      RETURNING *;
    `,
    [
      session.id,
      JSON.stringify(songs),
      currentSongId,
      positionMs,
      isPlaying,
      req.appUser.id,
      req.appUser.email,
    ]
  );
  await pool.query(`UPDATE jam_sessions SET updated_at = NOW() WHERE id = $1`, [session.id]);
  const mappedQueue = mapJamQueueRow(upsert.rows[0]);
  broadcastJamEvent(session.id, {
    type: 'jam_queue_updated',
    sessionId: session.id,
    sessionCode: session.code,
    queue: mappedQueue,
  });
  return res.json({ queue: mappedQueue });
});

app.delete('/v1/playlists/:id/tracks/:index', async (req, res) => {
  const ownerKey = String(req.playlistOwnerKey || req.query.ownerKey || req.body?.ownerKey || '');
  const playlistId = req.params.id;
  const index = Number(req.params.index);
  if (!validateOwnerKey(ownerKey)) {
    return res.status(400).json({ error: 'ownerKey is required' });
  }
  if (!Number.isInteger(index) || index < 0) {
    return res.status(400).json({ error: 'index must be a non-negative integer' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const del = await client.query(
      `
        DELETE FROM playlist_tracks
        WHERE id IN (
          SELECT id
          FROM playlist_tracks
          WHERE playlist_id = $1 AND owner_key = $2
          ORDER BY track_index ASC
          OFFSET $3 LIMIT 1
        )
        RETURNING id;
      `,
      [playlistId, ownerKey, index]
    );
    if (del.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'track_not_found' });
    }

    const rows = await client.query(
      `
        SELECT id
        FROM playlist_tracks
        WHERE playlist_id = $1 AND owner_key = $2
        ORDER BY track_index ASC;
      `,
      [playlistId, ownerKey]
    );
    for (let i = 0; i < rows.rows.length; i++) {
      await client.query(`UPDATE playlist_tracks SET track_index = $1 WHERE id = $2`, [i, rows.rows[i].id]);
    }

    await refreshPlaylistStats(client, playlistId, ownerKey);

    await client.query('COMMIT');
    return res.status(204).send();
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});


registerListeningRoutes(app, pool);
registerLyricsRoutes(app, pool);
registerTvRemoteRoutes(app, pool);

/* DEVICES_ROUTES_v1 */
function _requireAppUser(req, res) {
  if (!req.appUser) {
    res.status(401).json({ error: 'unauthorized' });
    return null;
  }
  return req.appUser;
}

app.post('/v1/devices/register', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.body?.deviceId || '').trim();
  const name = String(req.body?.name || '').trim().slice(0, 80) || 'Dispositivo';
  const type = String(req.body?.type || 'unknown').trim();
  const platform = String(req.body?.platform || 'unknown').trim();
  const capabilities = req.body?.capabilities && typeof req.body.capabilities === 'object' ? req.body.capabilities : {};
  if (!deviceId) return res.status(400).json({ error: 'deviceId is required' });

  const existing = await pool.query(
    `SELECT id, is_active FROM devices WHERE user_id = $1 AND device_id = $2 LIMIT 1`,
    [user.id, deviceId]
  );
  let devicePk;
  if (existing.rows[0]) {
    devicePk = existing.rows[0].id;
    await pool.query(
      `UPDATE devices SET name = $1, type = $2, platform = $3, capabilities = $4, last_seen_at = NOW(), updated_at = NOW() WHERE id = $5`,
      [name, type, platform, capabilities, devicePk]
    );
  } else {
    devicePk = crypto.randomUUID();
    const anyActiveQ = await pool.query(`SELECT 1 FROM devices WHERE user_id = $1 AND is_active = TRUE LIMIT 1`, [user.id]);
    const isFirst = anyActiveQ.rowCount === 0;
    await pool.query(
      `INSERT INTO devices (id, user_id, device_id, name, type, platform, capabilities, last_seen_at, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), $8)`,
      [devicePk, user.id, deviceId, name, type, platform, capabilities, isFirst]
    );
    await pool.query(
      `INSERT INTO device_states (device_pk, is_playing) VALUES ($1, FALSE) ON CONFLICT (device_pk) DO NOTHING`,
      [devicePk]
    );
  }

  const devices = await listDevicesForUser(user.id);
  const me = devices.find((d) => d.id === devicePk);
  await emitDeviceListChanged(user.id);
  res.json({ device: me, activeDeviceId: devices.find((d) => d.isActive)?.deviceId || null });
});

app.get('/v1/devices', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const devices = await listDevicesForUser(user.id);
  const activeDeviceId = devices.find((d) => d.isActive)?.deviceId || null;
  res.json({ devices, activeDeviceId });
});

app.post('/v1/devices/:deviceId/heartbeat', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.params.deviceId || '');
  const devicePk = await getDevicePkByDeviceId(user.id, deviceId);
  if (!devicePk) return res.status(404).json({ error: 'device_not_found' });
  await pool.query(`UPDATE devices SET last_seen_at = NOW() WHERE id = $1`, [devicePk]);
  const state = req.body?.state;
  if (state && typeof state === 'object') {
    await persistDeviceState(devicePk, state);
    broadcastToUserDevices(user.id, { type: 'device_state', deviceId, state });
  }
  res.json({ ok: true });
});

app.patch('/v1/devices/:deviceId', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.params.deviceId || '');
  const devicePk = await getDevicePkByDeviceId(user.id, deviceId);
  if (!devicePk) return res.status(404).json({ error: 'device_not_found' });
  const name = req.body?.name != null ? String(req.body.name).trim().slice(0, 80) : null;
  if (name) await pool.query(`UPDATE devices SET name = $1, updated_at = NOW() WHERE id = $2`, [name, devicePk]);
  await emitDeviceListChanged(user.id);
  res.json({ ok: true });
});

app.delete('/v1/devices/:deviceId', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.params.deviceId || '');
  const devicePk = await getDevicePkByDeviceId(user.id, deviceId);
  if (!devicePk) return res.status(404).json({ error: 'device_not_found' });
  const wasActive = (await pool.query(`SELECT is_active FROM devices WHERE id = $1`, [devicePk])).rows[0]?.is_active;
  await pool.query(`DELETE FROM devices WHERE id = $1`, [devicePk]);
  if (wasActive) {
    const next = (await pool.query(
      `SELECT id FROM devices WHERE user_id = $1 ORDER BY last_seen_at DESC NULLS LAST LIMIT 1`,
      [user.id]
    )).rows[0];
    if (next) await setDeviceActiveExclusive(user.id, next.id);
  }
  await emitDeviceListChanged(user.id);
  res.json({ ok: true });
});

app.post('/v1/devices/:deviceId/transfer', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.params.deviceId || '');
  const devicePk = await getDevicePkByDeviceId(user.id, deviceId);
  if (!devicePk) return res.status(404).json({ error: 'device_not_found' });
  const withPlayback = req.body?.withPlayback !== false;

  const prevActive = (await pool.query(
    `SELECT d.id, d.device_id, s.current_song_json, s.position_ms, s.is_playing, s.queue_revision
     FROM devices d LEFT JOIN device_states s ON s.device_pk = d.id
     WHERE d.user_id = $1 AND d.is_active = TRUE LIMIT 1`,
    [user.id]
  )).rows[0];

  await setDeviceActiveExclusive(user.id, devicePk);

  if (withPlayback && prevActive && prevActive.id !== devicePk) {
    await enqueueDeviceCommand({
      userId: user.id,
      targetDevicePk: devicePk,
      sourceDevicePk: prevActive.id,
      command: 'transfer',
      payload: {
        currentSong: prevActive.current_song_json || null,
        positionMs: prevActive.position_ms != null ? Number(prevActive.position_ms) : 0,
        isPlaying: !!prevActive.is_playing,
      },
    });
    await enqueueDeviceCommand({
      userId: user.id,
      targetDevicePk: prevActive.id,
      sourceDevicePk: devicePk,
      command: 'pause',
      payload: { reason: 'transferred', toDeviceId: deviceId },
    });
  }

  await emitDeviceListChanged(user.id);
  res.json({ ok: true });
});

app.post('/v1/devices/:deviceId/command', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const targetDeviceId = String(req.params.deviceId || '');
  const command = String(req.body?.command || '').trim();
  const payload = req.body?.payload && typeof req.body.payload === 'object' ? req.body.payload : {};
  if (!command) return res.status(400).json({ error: 'command is required' });
  const targetDevicePk = await getDevicePkByDeviceId(user.id, targetDeviceId);
  if (!targetDevicePk) return res.status(404).json({ error: 'device_not_found' });
  const srcDeviceId = String(req.headers['x-device-id'] || '').trim();
  const sourceDevicePk = srcDeviceId ? await getDevicePkByDeviceId(user.id, srcDeviceId) : null;
  const result = await enqueueDeviceCommand({ userId: user.id, targetDevicePk, sourceDevicePk, command, payload });
  res.json(result);
});

app.get('/v1/devices/commands', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const deviceId = String(req.headers['x-device-id'] || '').trim();
  if (!deviceId) return res.status(400).json({ error: 'X-Device-Id header is required' });
  const devicePk = await getDevicePkByDeviceId(user.id, deviceId);
  if (!devicePk) return res.status(404).json({ error: 'device_not_found' });
  const since = req.query.since ? new Date(String(req.query.since)) : null;
  const params = [devicePk];
  let where = `target_device_pk = $1 AND consumed_at IS NULL`;
  if (since && !isNaN(since.getTime())) {
    params.push(since.toISOString());
    where += ` AND created_at > $2`;
  }
  const { rows } = await pool.query(
    `SELECT id, command, payload, source_device_pk, created_at
     FROM device_commands WHERE ${where} ORDER BY created_at ASC LIMIT 50`,
    params
  );
  res.json({
    commands: rows.map((r) => ({
      id: r.id,
      command: r.command,
      payload: r.payload || {},
      sourceDevicePk: r.source_device_pk,
      createdAt: r.created_at,
    })),
  });
});

app.post('/v1/devices/commands/:id/ack', async (req, res) => {
  const user = _requireAppUser(req, res); if (!user) return;
  const id = String(req.params.id || '');
  await pool.query(
    `UPDATE device_commands SET consumed_at = NOW() WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL`,
    [id, user.id]
  );
  res.json({ ok: true });
});

app.use((err, _req, res, _next) => {
  console.error('[PlaylistAPI] unhandled error:', err);
  return res.status(500).json({ error: 'internal_server_error' });
});

const server = createServer(app);
const jamWss = new WebSocketServer({ noServer: true });

/* DEVICES_WSS_v1 */
const devicesWss = new WebSocketServer({ noServer: true });
let devicesWsHeartbeatTimer = null;

devicesWss.on('connection', (ws, meta) => {
  ws.isAlive = true;
  ws.userId = meta.userId;
  addDeviceWsClient(meta.userId, ws);

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('close', () => {
    const userId = ws.userId;
    removeDeviceWsClient(userId, ws);
    emitDeviceListChanged(userId).catch(() => {});
  });

  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'identify') {
      const deviceId = String(msg.deviceId || '');
      if (!deviceId) return;
      const devicePk = await getDevicePkByDeviceId(meta.userId, deviceId);
      if (!devicePk) return;
      ws.devicePk = devicePk;
      ws.deviceId = deviceId;
      deviceWsByDevicePk.set(devicePk, ws);
      await pool.query(`UPDATE devices SET last_seen_at = NOW() WHERE id = $1`, [devicePk]);
      const devices = await listDevicesForUser(meta.userId);
      const activeDeviceId = devices.find((d) => d.isActive)?.deviceId || null;
      try { ws.send(JSON.stringify({ type: 'device_list', devices, activeDeviceId })); } catch {}
      const pending = await pool.query(
        `SELECT id, command, payload, source_device_pk FROM device_commands
         WHERE target_device_pk = $1 AND consumed_at IS NULL ORDER BY created_at ASC LIMIT 50`,
        [devicePk]
      );
      for (const row of pending.rows) {
        try {
          ws.send(JSON.stringify({ type: 'command', id: row.id, command: row.command, payload: row.payload || {}, sourceDevicePk: row.source_device_pk }));
        } catch {}
      }
      await emitDeviceListChanged(meta.userId);
      return;
    }

    if (msg.type === 'state' && ws.devicePk) {
      await persistDeviceState(ws.devicePk, msg.state || {});
      await pool.query(`UPDATE devices SET last_seen_at = NOW() WHERE id = $1`, [ws.devicePk]);
      broadcastToUserDevices(meta.userId, { type: 'device_state', deviceId: ws.deviceId, state: msg.state || {} }, ws);
      return;
    }

    if (msg.type === 'ack_command') {
      const id = String(msg.id || '');
      if (id) {
        await pool.query(
          `UPDATE device_commands SET consumed_at = NOW() WHERE id = $1 AND user_id = $2 AND consumed_at IS NULL`,
          [id, meta.userId]
        );
      }
      return;
    }

    if (msg.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong' })); } catch {}
      return;
    }
  });
});


jamWss.on('connection', (ws, meta) => {
  ws.isAlive = true;
  ws.jamSessionId = meta.sessionId;
  ws.jamUserId = meta.userId;
  addJamWsClient(meta.sessionId, ws);
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  try {
    ws.send(JSON.stringify({ type: 'jam_connected', sessionCode: meta.sessionCode }));
  } catch {}
  ws.on('close', () => {
    removeJamWsClient(meta.sessionId, ws);
  });
});

/**
 * El token de sesión viaja en la query string (`?token=...`). Eso lo deja
 * escrito en los registros de acceso de cualquier proxy del camino, incluido el
 * borde de Cloudflare. Se acepta también por cabecera `Authorization`, que no
 * se registra, para que el cliente pueda migrar sin romper a los que ya están
 * conectados; la query se mantiene sólo por compatibilidad.
 */
function websocketToken(request, reqUrl) {
  const auth = String(request.headers.authorization || '');
  if (auth.startsWith('Bearer ')) {
    const fromHeader = auth.slice(7).trim();
    if (fromHeader) return fromHeader;
  }
  return String(reqUrl.searchParams.get('token') || '').trim();
}

server.on('upgrade', async (request, socket, head) => {
  try {
    // Cada upgrade dispara al menos una consulta a Postgres antes de rechazar,
    // así que un flujo de conexiones sin credencial válida es un DoS barato.
    if (consume(`ws|${request.socket?.remoteAddress || 'unknown'}`, WINDOWS.API)) {
      socket.destroy();
      return;
    }

    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
        /* DEVICES_UPGRADE_v1 */
    if (reqUrl.pathname === '/ws/devices') {
      const tokenD = websocketToken(request, reqUrl);
      if (!tokenD) { socket.destroy(); return; }
      const userD = await getSessionUserByToken(tokenD);
      if (!userD?.id) { socket.destroy(); return; }
      devicesWss.handleUpgrade(request, socket, head, (ws) => {
        devicesWss.emit('connection', ws, { userId: userD.id });
      });
      return;
    }
if (reqUrl.pathname !== '/ws/jam') {
      socket.destroy();
      return;
    }
    const code = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
    const token = websocketToken(request, reqUrl);
    if (!code || !token) {
      socket.destroy();
      return;
    }
    const user = await getSessionUserByToken(token);
    if (!user?.id) {
      socket.destroy();
      return;
    }
    const sessionQ = await pool.query(
      `SELECT * FROM jam_sessions WHERE code = $1 AND active = TRUE LIMIT 1`,
      [code]
    );
    const session = sessionQ.rows[0];
    if (!session) {
      socket.destroy();
      return;
    }
    const membershipQ = await pool.query(
      `SELECT id FROM jam_session_members WHERE session_id = $1 AND user_id = $2 LIMIT 1`,
      [session.id, user.id]
    );
    if (!membershipQ.rows[0]) {
      socket.destroy();
      return;
    }
    jamWss.handleUpgrade(request, socket, head, (ws) => {
      jamWss.emit('connection', ws, { sessionId: session.id, sessionCode: session.code, userId: user.id });
    });
  } catch {
    socket.destroy();
  }
});

ensureSchema()
  .then(() => {
    jamWsHeartbeatTimer = setInterval(() => {
      for (const client of jamWss.clients) {
        if (client.readyState !== 1) continue;
        if (client.isAlive === false) {
          try {
            client.terminate();
          } catch {}
          continue;
        }
        client.isAlive = false;
        try {
          client.ping();
        } catch {}
      }
    }, 15000);

    /* DEVICES_HEARTBEAT_v1 */
    devicesWsHeartbeatTimer = setInterval(() => {
      for (const client of devicesWss.clients) {
        if (client.readyState !== 1) continue;
        if (client.isAlive === false) {
          try { client.terminate(); } catch {}
          continue;
        }
        client.isAlive = false;
        try { client.ping(); } catch {}
      }
    }, 15000);

    server.listen(PORT, () => {
      console.log(`[PlaylistAPI] listening on :${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[PlaylistAPI] failed to start:', err);
    process.exit(1);
  });
