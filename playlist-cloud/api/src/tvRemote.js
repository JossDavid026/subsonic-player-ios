import { randomUUID } from 'node:crypto';
import { isUuid } from './security/httpGuards.js';

const path = '/v1/tv-remote';
const presenceMs = 9_000;
const deliveryMs = 4_000;
const confirmationMs = 8_000;
const text = value => typeof value === 'string' ? value.slice(0, 240) : '';
const isIndex = value => Number.isSafeInteger(value) && value >= 0;

function readSong(song) {
  return { title: text(song?.title), artist: text(song?.artist) };
}

function readPlayback(state) {
  const { volume } = state;
  const validVolume = ['system', 'player'].includes(volume?.source) &&
    [volume?.min, volume?.level, volume?.max].every(isIndex) &&
    volume.min <= volume.level && volume.level <= volume.max && volume.max > volume.min && volume.max <= 1000;
  const queueToken = typeof state.queueToken === 'string' && isUuid(state.queueToken) ? state.queueToken : null;
  return {
    currentSong: state.currentSong ? readSong(state.currentSong) : null,
    isPlaying: state.isPlaying === true,
    volume: validVolume ? { source: volume.source, level: volume.level, min: volume.min, max: volume.max } : null,
    currentIndex: isIndex(state.currentIndex) ? state.currentIndex : -1,
    queueToken,
    queue: queueToken && Array.isArray(state.queue)
      ? state.queue.slice(0, 30).filter(song => isIndex(song?.index)).map(song => ({ ...readSong(song), index: song.index }))
      : [],
  };
}

function readAction(action) {
  switch (action?.type) {
    case 'play': case 'pause': case 'next': case 'previous':
      return { type: action.type };
    case 'volume':
      return [-1, 1].includes(action.direction) ? { type: 'volume', direction: action.direction } : null;
    case 'select':
      return isIndex(action.index) && typeof action.queueToken === 'string' && isUuid(action.queueToken)
        ? { type: 'select', index: action.index, queueToken: action.queueToken } : null;
    default:
      return null;
  }
}

async function pairedTelevisions(pool, userId, sessionId = null) {
  const { rows } = await pool.query(`
    SELECT id, device_name FROM user_sessions
    WHERE user_id = $1 AND device_kind = 'tv' AND revoked_at IS NULL AND expires_at > NOW()
      AND ($2::uuid IS NULL OR id = $2)
    ORDER BY created_at DESC
  `, [userId, sessionId]);
  return rows;
}

export function registerTvRemoteRoutes(app, pool) {
  const receivers = new Map();

  function remove(sessionId, receiver) {
    if (receivers.get(sessionId) !== receiver) return;
    receivers.delete(sessionId);
    clearTimeout(receiver.presenceTimer);
    const command = receiver.command;
    command?.finish(command.delivered ? 'unconfirmed' : 'offline');
  }

  app.get(path, async (req, res) => {
    if (!req.appUser?.id) return res.status(401).json({ error: 'unauthorized' });
    const televisions = await pairedTelevisions(pool, req.appUser.id);
    return res.json({ televisions: televisions.map(({ id, device_name }) => ({
      id, name: device_name || 'Televisión', state: receivers.get(id)?.state ?? null,
    })) });
  });

  app.post(`${path}/receiver`, async (req, res) => {
    const user = req.appUser;
    if (!user?.sessionId) return res.status(401).json({ error: 'unauthorized' });
    const { receiverId, state, receipt } = req.body ?? {};
    if (typeof receiverId !== 'string' || !isUuid(receiverId) || !state || typeof state !== 'object' || Array.isArray(state)) {
      return res.status(400).json({ error: 'invalid_receiver' });
    }
    if (!(await pairedTelevisions(pool, user.id, user.sessionId)).length) {
      return res.status(403).json({ error: 'tv_session_required' });
    }
    if (res.destroyed) return;

    let receiver = receivers.get(user.sessionId);
    if (receiver && receiver.id !== receiverId) remove(user.sessionId, receiver);
    if (!receiver || receiver.id !== receiverId) {
      receiver = { id: receiverId, command: null };
      receivers.set(user.sessionId, receiver);
    }
    receiver.state = readPlayback(state);
    clearTimeout(receiver.presenceTimer);
    receiver.presenceTimer = setTimeout(() => remove(user.sessionId, receiver), presenceMs);
    receiver.presenceTimer.unref();

    const command = receiver.command;
    if (command?.delivered && command.id === receipt?.id && typeof receipt.ok === 'boolean') {
      command.finish(receipt.ok ? 'completed' : 'failed', text(receipt.error));
    }
    if (!command || command.delivered) return res.json({ command: null });
    const remainingMs = command.deliverBy - Date.now();
    if (remainingMs <= 0) {
      command.finish('offline');
      return res.json({ command: null });
    }
    command.delivered = true;
    return res.json({ command: { id: command.id, action: command.action, remainingMs } });
  });

  app.delete(`${path}/receiver`, (req, res) => {
    if (!req.appUser?.sessionId) return res.status(401).json({ error: 'unauthorized' });
    const sessionId = req.appUser.sessionId;
    const receiver = receivers.get(sessionId);
    if (receiver && receiver.id === req.body?.receiverId) remove(sessionId, receiver);
    return res.json({ ok: true });
  });

  app.post(`${path}/:id/command`, async (req, res) => {
    if (!req.appUser?.id) return res.status(401).json({ error: 'unauthorized' });
    const sessionId = req.params.id;
    const action = readAction(req.body);
    if (!action) return res.status(400).json({ error: 'invalid_command' });
    if (!isUuid(sessionId) || !(await pairedTelevisions(pool, req.appUser.id, sessionId)).length) {
      return res.status(404).json({ error: 'tv_not_found' });
    }
    if (res.destroyed) return;
    const receiver = receivers.get(sessionId);
    if (!receiver) return res.status(409).json({ error: 'tv_offline' });
    if (receiver.command) return res.status(409).json({ error: 'tv_busy' });

    const command = {
      id: randomUUID(), action, deliverBy: Date.now() + deliveryMs, delivered: false,
      finish(status, error) {
        clearTimeout(timeout);
        receiver.command = null;
        if (!res.destroyed) res.json({ status, ...(error ? { error } : {}) });
      },
    };
    const timeout = setTimeout(() => command.finish(command.delivered ? 'unconfirmed' : 'offline'), confirmationMs);
    receiver.command = command;
    res.once('close', () => {
      if (receiver.command === command && !command.delivered) command.finish('offline');
    });
  });
}
