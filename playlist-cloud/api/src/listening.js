/** Historial privado de escucha: cada teléfono envía contadores acumulativos. */
export async function ensureListeningSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS listening_buckets (
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      id UUID NOT NULL,
      day DATE NOT NULL,
      track_key TEXT NOT NULL,
      song JSONB NOT NULL,
      seconds DOUBLE PRECISION NOT NULL CHECK (seconds >= 0 AND seconds <= 86400),
      plays INTEGER NOT NULL CHECK (plays >= 0 AND plays <= 100000),
      first_at BIGINT NOT NULL,
      last_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, id)
    );
    CREATE INDEX IF NOT EXISTS listening_buckets_user_day ON listening_buckets(user_id, day);
  `);
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (value, maximum) => typeof value === 'string' ? value.trim().slice(0, maximum) : '';

export function validateListeningBucket(input, now = Date.now()) {
  if (!input || !uuid.test(input.id || '') || !/^\d{4}-\d{2}-\d{2}$/.test(input.day || '')) return null;
  const dayTime = Date.parse(`${input.day}T00:00:00Z`);
  if (!Number.isFinite(dayTime) || new Date(dayTime).toISOString().slice(0, 10) !== input.day || dayTime < Date.UTC(2020, 0, 1) || dayTime > now + 86400000) return null;
  const { seconds, plays, firstAt, lastAt } = input;
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400 || !Number.isInteger(plays) || plays < 0 || plays > 100000) return null;
  if (!Number.isSafeInteger(firstAt) || !Number.isSafeInteger(lastAt) || firstAt < Date.UTC(2020, 0, 1) || lastAt < firstAt || lastAt > now + 86400000) return null;
  // El día es local al dispositivo; se admite la diferencia de huso, no otro año.
  if (Math.abs(firstAt - dayTime) > 172800000 || Math.abs(lastAt - dayTime) > 172800000) return null;
  const trackKey = text(input.trackKey, 160);
  const song = input.song || {};
  const id = text(song.id, 200);
  if (!trackKey || !id || ['__proto__', 'constructor', 'prototype'].includes(trackKey)) return null;
  const coverArt = text(song.coverArt, 300);
  return {
    id: input.id, day: input.day, trackKey, seconds, plays, firstAt, lastAt,
    song: {
      id, title: text(song.title, 300), artist: text(song.artist, 200), album: text(song.album, 300),
      artistId: text(song.artistId, 200), albumId: text(song.albumId, 200), genre: text(song.genre, 100),
      duration: Number.isFinite(song.duration) ? Math.min(86400, Math.max(0, song.duration)) : 0,
      // Se guardan identificadores de portada; nunca URLs firmadas ni rutas locales.
      coverArt: coverArt && !/[:/?\\]/.test(coverArt) ? coverArt : undefined,
      parent: '', isDir: false,
    },
  };
}

export async function readListeningYear(db, userId, year) {
  const parameters = [userId, `${year}-01-01`, `${year + 1}-01-01`];
  const tracks = await db.query(`
    SELECT track_key, (array_agg(song ORDER BY last_at DESC))[1] AS song,
      SUM(seconds) AS seconds, SUM(plays) AS plays, MIN(first_at) AS first_at, MAX(last_at) AS last_at
    FROM listening_buckets WHERE user_id=$1 AND day >= $2::date AND day < $3::date GROUP BY track_key
  `, parameters);
  const days = await db.query(`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, SUM(seconds) AS seconds
    FROM listening_buckets WHERE user_id=$1 AND day >= $2::date AND day < $3::date GROUP BY day
  `, parameters);
  const result = { tracks: {}, days: {}, firstAt: null, lastAt: null };
  for (const row of tracks.rows) {
    result.tracks[row.track_key] = { song: row.song, seconds: Number(row.seconds), plays: Number(row.plays), lastAt: Number(row.last_at) };
    result.firstAt = Math.min(result.firstAt ?? Number(row.first_at), Number(row.first_at));
    result.lastAt = Math.max(result.lastAt ?? Number(row.last_at), Number(row.last_at));
  }
  for (const row of days.rows) result.days[row.day] = Number(row.seconds);
  return result;
}

export function registerListeningRoutes(app, pool) {
  const guarded = handler => async (req, res, next) => {
    if (!req.appUser?.id) return res.status(401).json({ error: 'unauthorized' });
    try { await handler(req, res); } catch (error) { next(error); }
  };

  app.post('/v1/account/listening', guarded(async (req, res) => {
    const input = req.body?.buckets;
    if (!Array.isArray(input) || input.length < 1 || input.length > 100) return res.status(400).json({ error: 'invalid_batch' });
    const buckets = input.map(bucket => validateListeningBucket(bucket));
    if (buckets.some(bucket => !bucket)) return res.status(400).json({ error: 'invalid_bucket' });
    if (new Set(buckets.map(bucket => bucket.id)).size !== buckets.length) return res.status(400).json({ error: 'duplicate_bucket' });
    const db = await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const accepted = [];
      for (const bucket of buckets) {
        const result = await db.query(`
          INSERT INTO listening_buckets (user_id,id,day,track_key,song,seconds,plays,first_at,last_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
          ON CONFLICT (user_id,id) DO UPDATE SET
            seconds=GREATEST(listening_buckets.seconds,EXCLUDED.seconds),
            plays=GREATEST(listening_buckets.plays,EXCLUDED.plays),
            last_at=GREATEST(listening_buckets.last_at,EXCLUDED.last_at)
          WHERE listening_buckets.day=EXCLUDED.day AND listening_buckets.track_key=EXCLUDED.track_key
          RETURNING id,seconds,plays
        `, [req.appUser.id, bucket.id, bucket.day, bucket.trackKey, bucket.song, bucket.seconds, bucket.plays, bucket.firstAt, bucket.lastAt]);
        if (!result.rows.length) {
          await db.query('ROLLBACK');
          return res.status(409).json({ error: 'bucket_identity_conflict' });
        }
        accepted.push(result.rows[0]);
      }
      const years = {};
      for (const year of new Set(buckets.map(bucket => Number(bucket.day.slice(0, 4))))) {
        years[year] = await readListeningYear(db, req.appUser.id, year);
      }
      await db.query('COMMIT');
      res.json({ accepted, years });
    } catch (error) {
      await db.query('ROLLBACK');
      throw error;
    } finally { db.release(); }
  }));

  app.get('/v1/account/listening/:year', guarded(async (req, res) => {
    const year = Number(req.params.year);
    if (!/^\d{4}$/.test(req.params.year) || year < 2020 || year > new Date().getFullYear() + 1) return res.status(400).json({ error: 'invalid_year' });
    const db = await pool.connect();
    try {
      await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const result = await readListeningYear(db, req.appUser.id, year);
      const available = await db.query(`SELECT DISTINCT EXTRACT(YEAR FROM day)::int AS year FROM listening_buckets WHERE user_id=$1 ORDER BY year DESC`, [req.appUser.id]);
      await db.query('COMMIT');
      res.json({ year, stats: result, availableYears: available.rows.map(row => row.year) });
    } catch (error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }));
}
