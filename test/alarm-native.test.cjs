const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const root = 'android/app/src/main/java/com/subsonic/player/';
const source = name => fs.readFileSync(root + name, 'utf8');
const scheduler = source('alarm/AlarmScheduler.kt');
const service = source('alarm/AlarmRingingService.kt');
const moduleSource = source('alarm/AlarmModule.kt');
function method(text, from, until) { const start = text.indexOf(from); assert.ok(start >= 0, from); return text.slice(start, until ? text.indexOf(until, start + from.length) : undefined); }

// Source contract checks, NOT JVM/device tests. Runtime dates/races are covered in the JS suites.
test('agenda versionada y confirmada; el receptor consume únicas y agenda recurrencia antes del servicio (H1)', () => {
  const repository = source('alarm/AlarmRepository.kt');
  assert.match(repository, /VERSION = 1/);
  assert.match(repository, /\.commit\(\)/);
  const fire = method(scheduler, 'fun fire(', 'fun finish(');
  assert.match(fire, /schedule\(id, "regular", next\)/);
  assert.match(fire, /else alarm\.put\("enabled", false\)/);
  assert.ok(fire.indexOf('repository.save(state)') < fire.indexOf('sessions.optJSONObject(0)'));
  const receiver = source('alarm/AlarmReceiver.kt');
  assert.ok(receiver.indexOf('.fire(intent)') < receiver.indexOf('AlarmRingingService.start(context)'));
});

test('reprogramación al arrancar/hora/zona/actualizar sin iniciar servicio ni Direct Boot (H2)', () => {
  const manifest = fs.readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8');
  for (const action of ['BOOT_COMPLETED', 'TIME_SET', 'TIMEZONE_CHANGED', 'MY_PACKAGE_REPLACED']) assert.ok(manifest.includes(action));
  assert.ok(manifest.includes('android.permission.RECEIVE_BOOT_COMPLETED'));
  assert.doesNotMatch(manifest, /directBootAware|LOCKED_BOOT_COMPLETED/);
  const receiver = source('alarm/AlarmRescheduleReceiver.kt');
  assert.match(receiver, /\.reconcile\(/);
  assert.doesNotMatch(receiver, /startForegroundService\(|startService\(|AlarmRingingService\.start/);
  const permissions = JSON.parse(fs.readFileSync('app.json')).expo.android.permissions;
  for (const permission of ['RECEIVE_BOOT_COMPLETED', 'SCHEDULE_EXACT_ALARM', 'USE_FULL_SCREEN_INTENT', 'WAKE_LOCK', 'VIBRATE']) assert.ok(permissions.includes(permission));
});

test('identidad URI por ID y tipo evita la colisión auditada y separa posposición (H13)', () => {
  const oldHash = id => { let hash = 0; for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) | 0; return Math.abs(hash) % 1000000 + 100000; };
  assert.equal(oldHash('mrg000000000an'), oldHash('mrg000000000c0'));
  assert.match(scheduler, /\.authority\(kind\)\.appendPath\(id\)/);
  assert.match(scheduler, /data = identity\(id, kind\)/);
  assert.match(scheduler, /schedule\(id, "snooze", at\)/);
  assert.match(scheduler, /schedule\(id, "regular",/);
  const migration = method(scheduler, 'fun reconcile(', 'private fun session(');
  assert.match(migration, /!state\.optBoolean\("migrated"\) && migrate/);
  assert.match(migration, /if \(!alarms.has\(id\)\)/);
  assert.match(migration, /cancelLegacy\(id\)/);
  assert.match(scheduler, /99_099/);
});

test('peek nativo no consume; cancelar B no detiene servicio global (H6/H7)', () => {
  const peek = method(moduleSource, 'fun checkPendingAlarm(', 'fun isSessionActive(');
  assert.match(peek, /\.active\(\)/);
  assert.doesNotMatch(peek, /\.remove\(|cancel.*Notification|\.finish\(/);
  const remove = method(scheduler, 'fun remove(', 'fun reconcile(');
  assert.doesNotMatch(remove, /stopService|AlarmRingingService|sessions/);
  assert.match(service, /putExtra\("SESSION_ID", id\)/);
  assert.match(scheduler, /active\?\.optString\("sessionId"\) != sessionId/);
});

test('un único programador setAlarmClock; showIntent abre Activity y posponer confirma antes de terminar (H10/H11)', () => {
  assert.match(scheduler, /val show = PendingIntent.getActivity/);
  assert.match(scheduler, /AlarmClockInfo\(at, show\)/);
  assert.doesNotMatch(service + scheduler + moduleSource, /setExactAndAllowWhileIdle/);
  const snooze = method(service, 'fun snoozeSession(', 'private fun refreshSession(');
  assert.ok(snooze.indexOf('.snooze(id, minutes)') < snooze.indexOf('finish(this, id)'));
  const bridgeSnooze = method(moduleSource, 'fun snoozeSession(', 'fun acknowledgeStop(');
  assert.ok(bridgeSnooze.indexOf('.snooze(') < bridgeSnooze.indexOf('AlarmRingingService.finish('));
  assert.match(scheduler, /minOf\(next, a.getLong\("nextFireTime"\)\)/);
  assert.match(scheduler, /minOf\(next, a.getLong\("snoozeAt"\)\)/);
});

test('relevo conserva foreground y controles; error/lease recuperan respaldo y recursos se liberan (H3/H5)', () => {
  const handoff = method(service, 'fun confirmMusic(', 'fun resumeTone(');
  assert.match(handoff, /releaseTone\(\)/);
  assert.doesNotMatch(handoff, /stopForeground|stopSelf|\.finish\(/);
  assert.match(service, /setOnErrorListener/);
  assert.match(service, /prepareAsync\(\)/);
  assert.match(service, /player === prepared/);
  assert.match(service, /R\.raw\.alarm_fallback/);
  assert.match(service, /SystemClock.elapsedRealtime\(\) >= musicLeaseUntil/);
  assert.match(service, /requestAudioFocus/);
  assert.match(service, /abandonAudioFocusRequest/);
  assert.match(service, /PowerManager.PARTIAL_WAKE_LOCK/);
  assert.match(service, /if \(it.isHeld\) it.release\(\)/);
  assert.match(service, /return START_STICKY/);
});

test('Detener avisa a JS, usa confirmación y media key de respaldo sin binder privado (H6)', () => {
  assert.match(service, /AlarmEvents.publish\(context, sessionId, "ended"\)/);
  const music = source('alarm/AlarmMusicController.kt');
  assert.match(music, /KEYCODE_MEDIA_PAUSE/);
  assert.match(music, /acknowledge\(sessionId: String\)/);
  for (const file of fs.readdirSync(root + 'alarm').filter(name => name.endsWith('.kt'))) {
    assert.doesNotMatch(source('alarm/' + file), /MusicBinder|com\.doublesymmetry|bindService\(/);
  }
});

test('overlay nativo se limpia por broadcast y destrucción, sin depender de JS (H6)', () => {
  const activity = source('MainActivity.kt');
  assert.match(activity, /IntentFilter\(AlarmEvents.ACTION\)/);
  assert.match(activity, /else disableLockScreenOverlay\(\)/);
  assert.match(activity, /window.clearFlags\(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON\)/);
  assert.match(method(activity, 'override fun onDestroy()', 'fun enableLockScreenOverlay'), /disableLockScreenOverlay\(\)/);
});

test('notificación respeta posposición desactivada; silencio afecta tono/vibración; máximo 0 sin corte (H12)', () => {
  assert.match(service, /if \(alarm.optBoolean\("snoozeEnabled", true\)\)/);
  const muted = method(service, 'fun setMuted(', 'private fun startVibration(');
  assert.match(muted, /releaseTone\(\)/); assert.match(muted, /vibrator\?\.cancel\(\)/);
  assert.match(service, /maxMinutes > 0/);
  assert.match(scheduler, /optInt\("maxRingMinutes", 0\)/);
});
