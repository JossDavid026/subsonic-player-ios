const MAX_LYRIC_LENGTH = 64_000;
const MAX_REVISION = 2_147_483_646;

export async function ensureLyricsSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_song_lyrics (
      user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
      track_key TEXT NOT NULL,
      format TEXT NOT NULL CHECK (format IN ('lrc', 'plain')),
      content TEXT NOT NULL,
      origin TEXT NOT NULL CHECK (origin IN ('manual', 'whisper')),
      revision INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (user_id, track_key)
    )
  `);
}

async function readLyric(pool, userId, trackKey) {
  const { rows } = await pool.query(`
    SELECT format, content, origin, revision FROM user_song_lyrics
    WHERE user_id = $1 AND track_key = $2
  `, [userId, trackKey]);
  return rows[0] ?? null;
}

export function registerLyricsRoutes(app, pool) {
  const path = '/v1/account/lyrics/:trackKey';
  const identify = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.appUser?.id) return res.status(401).json({ error: 'unauthorized' });
    if (!/^[a-f0-9]{32}$/.test(req.params.trackKey)) return res.status(400).json({ error: 'invalid_track_key' });
    next();
  };

  app.get(path, identify, async (req, res) => {
    res.json({ lyrics: await readLyric(pool, req.appUser.id, req.params.trackKey) });
  });

  app.put(path, identify, async (req, res) => {
    const { format, content, origin, expectedRevision } = req.body ?? {};
    if (!['lrc', 'plain'].includes(format) || !['manual', 'whisper'].includes(origin) ||
        typeof content !== 'string' || !content.trim() || content.includes('\0') || content.length > MAX_LYRIC_LENGTH ||
        !Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > MAX_REVISION) {
      return res.status(400).json({ error: 'invalid_lyrics' });
    }

    const { trackKey } = req.params;
    const { id: userId } = req.appUser;
    const fields = [userId, trackKey, format, content, origin];
    const { rows } = expectedRevision === 0
      ? await pool.query(`
          INSERT INTO user_song_lyrics (user_id, track_key, format, content, origin)
          VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (user_id, track_key) DO NOTHING
          RETURNING format, content, origin, revision
        `, fields)
      : await pool.query(`
          UPDATE user_song_lyrics SET format = $3, content = $4, origin = $5, revision = revision + 1
          WHERE user_id = $1 AND track_key = $2 AND revision = $6
          RETURNING format, content, origin, revision
        `, [...fields, expectedRevision]);
    if (rows.length) return res.json({ lyrics: rows[0] });

    const current = await readLyric(pool, userId, trackKey);
    if (current?.format === format && current.content === content && current.origin === origin) {
      return res.json({ lyrics: current });
    }
    return res.status(409).json({ error: 'lyrics_conflict', revision: current?.revision ?? 0 });
  });
}
