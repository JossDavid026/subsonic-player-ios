const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const flush = () => new Promise(resolve => setImmediate(resolve));
const definition = (id = 'A') => ({ id, hour: 7, minute: 30, days: [false, true, true, true, true, true, false],
  enabled: true, name: id, mode: 'playlist', playlistId: 'chosen', snoozeEnabled: true, snoozeMinutes: 5, vibrationEnabled: true, createdAt: 1 });

async function fixture(options = {}) {
  const calls = []; const alerts = []; const writes = []; let event;
  const state = { definitions: options.nativeAlarms || null, session: options.session || null, failSchedule: false, failSnooze: false, permissions: true };
  const native = {
    reconcileAlarms: async json => { calls.push(['reconcile', JSON.parse(json)]); state.definitions ??= JSON.parse(json); return JSON.stringify(state.definitions); },
    checkAllAlarmPermissions: async () => ({ canScheduleExactAlarms: state.permissions, areNotificationsEnabled: true }),
    upsertAlarm: async json => {
      const alarm = JSON.parse(json); calls.push(['upsert', alarm]);
      if (state.failSchedule) throw new Error('schedule rejected');
      if (state.scheduleGate) await state.scheduleGate.promise;
      const result = { ...alarm, nextFireTime: alarm.enabled ? 1794576600000 : 0 };
      state.definitions = [...state.definitions.filter(a => a.id !== alarm.id), result];
      return JSON.stringify(result);
    },
    removeAlarm: async id => { calls.push(['remove', id]); state.definitions = state.definitions.filter(a => a.id !== id); },
    checkPendingAlarm: async () => state.session ? JSON.stringify(state.session) : null,
    isSessionActive: async id => state.session?.sessionId === id,
    finishSession: async id => { calls.push(['finish', id]); if (state.session?.sessionId === id) state.session = null; return true; },
    snoozeSession: async (id, minutes) => {
      calls.push(['snooze', id, minutes]);
      if (state.failSnooze) throw new Error('snooze rejected');
      state.session = null; return Date.now() + minutes * 60_000;
    },
  };
  class Playback {
    constructor(session) { this.session = session; calls.push(['constructor', session]); }
    async start() { calls.push(['start', this.session.sessionId]); }
    async stop() { calls.push(['stop', this.session.sessionId]); }
    async setMuted(value) { calls.push(['mute', value]); }
  }
  const stored = JSON.stringify({ state: { alarms: options.alarms || [definition()] }, version: 0 });
  const load = createLoader({
    '@react-native-async-storage/async-storage': { getItem: async () => {
      if (options.hydrationError) throw new Error('storage unavailable');
      return options.hydration ? options.hydration.promise : stored;
    }, setItem: async (_, value) => writes.push(JSON.parse(value)) },
    'react-native': { NativeModules: { AlarmModule: native }, Alert: { alert: (...args) => alerts.push(args) },
      NativeEventEmitter: class { addListener(_, callback) { event = callback; return { remove() {} }; } } },
    './playerStore': { usePlayerStore: { getState: () => ({ initTrackPlayer: async () => calls.push(['init']), restorePlaybackSession: async () => calls.push(['restore']) }) } },
    '../services/AlarmPlayback': { AlarmPlayback: Playback, withAlarmPlayerLock: fn => fn() },
  }, { console: { warn() {} } });
  const exported = load('src/store/alarmStore.ts');
  await flush();
  const store = exported.useAlarmStore;
  return { ...exported, store, calls, state, native, alerts, stored, writes, event: payload => event(payload) };
}

test('activar espera confirmación; fallo nativo deja el interruptor apagado (H8)', async () => {
  const h = await fixture({ alarms: [{ ...definition(), enabled: false }] });
  h.state.failSchedule = true;
  assert.equal(await h.store.getState().toggleAlarm('A'), false);
  assert.equal(h.store.getState().alarms[0].enabled, false);
  assert.equal(h.alerts.length, 1);
  h.state.failSchedule = false; h.state.scheduleGate = deferred();
  const work = h.store.getState().toggleAlarm('A'); await flush();
  assert.equal(h.store.getState().alarms[0].enabled, false);
  h.state.scheduleGate.resolve(); assert.equal(await work, true);
  assert.equal(h.store.getState().alarms[0].nextFireTime, 1794576600000);
});

test('crear y editar fallidos conservan la lista y configuración anterior (H8)', async () => {
  const h = await fixture(); h.state.failSchedule = true;
  assert.equal(await h.store.getState().addAlarm(definition('new')), false);
  assert.equal(await h.store.getState().updateAlarm('A', { hour: 10 }), false);
  assert.equal(h.store.getState().alarms.length, 1);
  assert.equal(h.store.getState().alarms[0].hour, 7);
});

test('activar comprueba permiso exacto (H8)', async () => {
  const h = await fixture({ alarms: [{ ...definition(), enabled: false }] }); h.state.permissions = false;
  assert.equal(await h.store.getState().toggleAlarm('A'), false);
  assert.equal(h.calls.some(([name]) => name === 'upsert'), false);
});

test('migración espera hidratación y reconcilia la única consumida desde nativo (H1/H2/H6)', async () => {
  const hydration = deferred();
  const h = await fixture({ hydration, nativeAlarms: [{ ...definition(), enabled: false }] });
  const work = h.store.getState().reconcileAlarms(); await flush();
  assert.equal(h.calls.length, 0);
  hydration.resolve(h.stored); assert.equal(await work, true);
  assert.equal(h.calls[0][1][0].playlistId, 'chosen');
  assert.equal(h.store.getState().alarms[0].enabled, false);
});

test('disparo se atiende antes de hidratar y consultar dos veces no consume ni duplica (H6)', async () => {
  const hydration = deferred();
  const session = { sessionId: 'native', alarmId: 'A', alarm: definition(), muted: false, music: false };
  const h = await fixture({ hydration, session });
  assert.equal(await h.store.getState().checkPendingAlarm(), true);
  assert.equal(await h.store.getState().checkPendingAlarm(), true);
  assert.equal(h.calls.filter(([name]) => name === 'start').length, 1);
  assert.equal(h.calls.find(([name]) => name === 'constructor')[1].alarm.playlistId, 'chosen');
  assert.equal(h.state.session.sessionId, 'native');
  assert.equal(h.writes.length, 0, 'no sobrescribir las alarmas con la lista aún vacía');
  hydration.resolve(h.stored);
});

test('fallo de hidratación impide migrar una lista vacía y avisa (H2/H6)', async () => {
  const h = await fixture({ hydrationError: true });
  assert.equal(await h.store.getState().reconcileAlarms(), false);
  assert.equal(h.calls.some(([name]) => name === 'reconcile'), false);
  assert.equal(h.writes.length, 0);
  assert.equal(h.alerts.length, 1);
});

test('evento con app activa muestra sesión; evento Detener limpia overlay JS sin esperar AppState (H6)', async () => {
  const h = await fixture(); h.store.getState().startListening();
  h.state.session = { sessionId: 's', alarmId: 'A', alarm: definition(), muted: false, music: false };
  h.event({ sessionId: 's', reason: 'started' }); await flush();
  assert.equal(h.store.getState().isRinging, true);
  h.state.session = null; h.event({ sessionId: 's', reason: 'ended' });
  assert.equal(h.store.getState().isRinging, false);
  await flush();
});

test('editar o eliminar B no detiene A; evento antiguo tampoco (H7)', async () => {
  const session = { sessionId: 'sA', alarmId: 'A', alarm: definition(), muted: false, music: false };
  const h = await fixture({ alarms: [definition(), definition('B')], session });
  h.store.getState().startListening(); await h.store.getState().checkPendingAlarm();
  await h.store.getState().updateAlarm('B', { enabled: false });
  await h.store.getState().deleteAlarm('B');
  h.event({ sessionId: 'old', reason: 'ended' }); await flush();
  assert.equal(h.store.getState().session.sessionId, 'sA');
  assert.equal(h.calls.some(([name]) => ['stop', 'finish'].includes(name)), false);
});

test('posposición fallida conserva sesión y sonido; éxito confirma primero (H8/H10)', async () => {
  const session = { sessionId: 'sA', alarmId: 'A', alarm: definition(), muted: false, music: false };
  const h = await fixture({ session }); await h.store.getState().checkPendingAlarm();
  h.state.failSnooze = true;
  assert.equal(await h.store.getState().snoozeAlarm(1), false);
  assert.equal(h.store.getState().isRinging, true);
  assert.equal(h.calls.some(([name]) => name === 'stop'), false);
  h.state.failSnooze = false;
  assert.equal(await h.store.getState().snoozeAlarm(30), true);
  assert.ok(h.calls.findIndex(([name]) => name === 'snooze') < h.calls.findIndex(([name]) => name === 'stop'));
});

test('música y posposición desactivadas se persisten, límite predeterminado sin máximo (H12)', async () => {
  const h = await fixture();
  await h.store.getState().updateAlarm('A', { soundEnabled: false, snoozeEnabled: false });
  const written = h.calls.find(([name]) => name === 'upsert')[1];
  assert.equal(written.soundEnabled, false); assert.equal(written.snoozeEnabled, false); assert.equal(written.maxRingMinutes, 0);
  h.state.session = { sessionId: 'sA', alarmId: 'A', alarm: written, muted: false, music: false };
  await h.store.getState().checkPendingAlarm();
  assert.equal(await h.store.getState().snoozeAlarm(), false);
  assert.equal(h.calls.some(([name]) => name === 'snooze'), false);
});

test('arranque con alarma pendiente omite restaurar música anterior (H4)', async () => {
  const h = await fixture({ session: { sessionId: 'sA', alarmId: 'A', alarm: definition(), muted: false, music: false } });
  await h.store.getState().restorePlaybackIfIdle();
  assert.equal(h.calls.some(([name]) => name === 'restore'), false);
  assert.equal(h.store.getState().isRinging, true);
});

test('fechas: hoy, mañana, día semanal exacto, domingo y cambio de mes (H1/H2)', async () => {
  const { calculateNextFireTime: next, formatAlarmCountdown } = await fixture();
  const one = { hour: 7, minute: 30, days: [] };
  const now = new Date(2026, 10, 12, 7, 0);
  assert.equal(next(one, now), new Date(2026, 10, 12, 7, 30).getTime());
  assert.equal(next(one, new Date(2026, 10, 12, 7, 30)), new Date(2026, 10, 13, 7, 30).getTime());
  const thursday = { ...one, days: [false, false, false, false, true, false, false] };
  assert.equal(next(thursday, new Date(2026, 10, 12, 7, 30)), new Date(2026, 10, 19, 7, 30).getTime());
  const sunday = { ...one, days: [true, false, false, false, false, false, false] };
  assert.equal(next(sunday, new Date(2026, 9, 31, 23, 0)), new Date(2026, 10, 1, 7, 30).getTime());
  assert.equal(formatAlarmCountdown(440 * 60_000, 0), 'Sonará en 7 h 20 min');
  assert.equal(formatAlarmCountdown(1, 2), 'Sonará ahora');
});

test('días de calendario atraviesan DST conservando hora local (H2)', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const { calculateNextFireTime: next } = await fixture();
    const now = new Date(2026, 2, 7, 8, 0);
    const at = new Date(next({ hour: 7, minute: 30, days: [true, false, false, false, false, false, false] }, now));
    assert.equal(at.getDate(), 8); assert.equal(at.getHours(), 7); assert.equal(at.getMinutes(), 30);
    assert.equal(at.getTime() - now.getTime(), 22.5 * 3600_000);
    const gap = new Date(next({ hour: 2, minute: 30, days: [] }, new Date(2026, 2, 8, 1, 0)));
    assert.equal(gap.getHours(), 3); assert.equal(gap.getMinutes(), 30);
    const overlap = next({ hour: 1, minute: 30, days: [] }, new Date('2026-11-01T00:00:00-04:00'));
    assert.equal(overlap, Date.parse('2026-11-01T01:30:00-04:00'));
    const afterFirst = new Date(next({ hour: 1, minute: 30, days: [] }, new Date('2026-11-01T01:45:00-04:00')));
    assert.equal(afterFirst.getDate(), 2); // Never ring twice in the repeated hour.
  } finally { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; }
});
