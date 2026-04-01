import express from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import multer from 'multer';
import { createServer } from 'node:http';
import { Pool } from 'pg';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';
const PLAYLIST_API_USERNAME = String(process.env.PLAYLIST_API_USERNAME || '');
const PLAYLIST_API_PASSWORD = String(process.env.PLAYLIST_API_PASSWORD || '');
const CREDENTIALS_ENC_KEY = String(process.env.CREDENTIALS_ENC_KEY || '');

if (!DATABASE_URL) {
  throw new Error('DATABASE_URL is required');
}

const pool = new Pool({
  connectionString: DATABASE_URL,
});

const app = express();
app.set('trust proxy', 1);
app.use(cors({ origin: CORS_ORIGIN === '*' ? true : CORS_ORIGIN }));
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

const LOGIN_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const LOGIN_MAX_ATTEMPTS_PER_WINDOW = 10;
const ACCOUNT_LOCK_THRESHOLD = 5;
const ACCOUNT_LOCK_MINUTES = 15;
const loginIpBuckets = new Map();

function getClientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  if (xff) return xff;
  return String(req.ip || req.socket?.remoteAddress || 'unknown');
}

function isRateLimited(req, email) {
  const now = Date.now();
  const key = `${getClientIp(req)}|${email}`;
  const existing = loginIpBuckets.get(key);
  if (!existing || now > existing.resetAt) {
    loginIpBuckets.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return false;
  }
  existing.count += 1;
  if (existing.count > LOGIN_MAX_ATTEMPTS_PER_WINDOW) return true;
  return false;
}

function resetRateLimitBucket(req, email) {
  const key = `${getClientIp(req)}|${email}`;
  loginIpBuckets.delete(key);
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
}

function validateOwnerKey(value) {
  return typeof value === 'string' && value.trim().length >= 1;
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
      SELECT u.id, u.email, u.name, u.role
      FROM user_sessions s
      JOIN app_users u ON u.id = s.user_id
      WHERE s.token_hash = $1
        AND s.expires_at > NOW()
      LIMIT 1;
    `,
    [tokenHash]
  );
  return rows[0] || null;
}

async function issueSessionForUser(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const sessionId = crypto.randomUUID();
  await pool.query(
    `
      INSERT INTO user_sessions (id, user_id, token_hash, expires_at)
      VALUES ($1, $2, $3, NOW() + INTERVAL '30 days');
    `,
    [sessionId, userId, tokenHash]
  );
  return token;
}

app.use('/v1', (req, res, next) => {
  getSessionUserByBearer(req)
    .then((sessionUser) => {
      if (sessionUser) {
        req.appUser = sessionUser;
        req.playlistOwnerKey = sessionUser.email;
        return next();
      }
      if (!PLAYLIST_API_USERNAME || !PLAYLIST_API_PASSWORD) {
        return next();
      }
      const creds = parseBasicAuth(req);
      if (!creds || creds.username !== PLAYLIST_API_USERNAME || creds.password !== PLAYLIST_API_PASSWORD) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Playlist API"');
        return res.status(401).json({ error: 'unauthorized' });
      }
      req.playlistOwnerKey = creds.username;
      return next();
    })
    .catch((err) => {
      console.error('[PlaylistAPI] auth middleware error:', err);
      return res.status(500).json({ error: 'internal_server_error' });
    });
});

app.post('/auth/register', async (req, res) => {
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

  const token = await issueSessionForUser(id);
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
  const token = await issueSessionForUser(user.id);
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

app.post('/v1/playlists/:id/cover', handlePlaylistCoverUpload, async (req, res) => {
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

app.use((err, _req, res, _next) => {
  console.error('[PlaylistAPI] unhandled error:', err);
  return res.status(500).json({ error: 'internal_server_error' });
});

const server = createServer(app);
const jamWss = new WebSocketServer({ noServer: true });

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

server.on('upgrade', async (request, socket, head) => {
  try {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (reqUrl.pathname !== '/ws/jam') {
      socket.destroy();
      return;
    }
    const code = String(reqUrl.searchParams.get('code') || '').trim().toUpperCase();
    const token = String(reqUrl.searchParams.get('token') || '').trim();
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
    server.listen(PORT, () => {
      console.log(`[PlaylistAPI] listening on :${PORT}`);
    });
  })
  .catch((err) => {
    console.error('[PlaylistAPI] failed to start:', err);
    process.exit(1);
  });
