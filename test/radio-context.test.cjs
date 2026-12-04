const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLoader } = require('./helpers/load-typescript.cjs');

const load = createLoader();
const { curveEnergy, matchMood, normalizePhrase } = load('src/features/radio/context.ts');
const { defaultCustomContext, defaultRadioSettings, getRadioContext, normalizeRadioSettings } = load('src/features/radio/settings.ts');

const contextAt = (hour, minute, settings = defaultRadioSettings, manualMoment) =>
    getRadioContext(settings, { hour, minute, manualMoment });

test('los horarios predeterminados cubren la medianoche y los tres límites de franja', () => {
    for (const [hour, minute, expected] of [
        [0, 0, 'night'], [5, 59, 'night'], [6, 0, 'morning'], [11, 59, 'morning'],
        [12, 0, 'afternoon'], [18, 59, 'afternoon'], [19, 0, 'night'], [23, 59, 'night'],
    ]) {
        assert.equal(contextAt(hour, minute).moment, expected);
    }
    assert.deepEqual(contextAt(7, 0).bpmRange, [105, 158]);
    assert.equal(contextAt(15, 0).bpmRange, undefined);
    assert.deepEqual(contextAt(21, 0).bpmRange, [60, 105]);
    assert.ok(contextAt(7, 0).energyCurve[2] > contextAt(21, 0).energyCurve[2]);
});

test('la personalización de horas respeta los minutos y la elección manual prevalece', () => {
    const settings = normalizeRadioSettings({
        schedule: { morning: { startMinute: 390 }, afternoon: { startMinute: 765 }, night: { startMinute: 1175 } },
        moodText: 'buenos días',
    });

    assert.equal(contextAt(22, 0, settings).moment, 'morning');
    assert.equal(contextAt(22, 0, settings, 'afternoon').moment, 'afternoon');
    settings.moodText = '';
    assert.equal(contextAt(6, 29, settings).moment, 'night');
    assert.equal(contextAt(6, 30, settings).moment, 'morning');
    assert.equal(contextAt(12, 44, settings).moment, 'morning');
    assert.equal(contextAt(12, 45, settings).moment, 'afternoon');
    assert.equal(contextAt(19, 34, settings).moment, 'afternoon');
    assert.equal(contextAt(19, 35, settings).moment, 'night');
});

test('apagar el reloj quita el sesgo de la franja y conserva las selecciones explícitas', () => {
    const settings = normalizeRadioSettings({ timeContextEnabled: false });
    const withoutClock = contextAt(8, 0, settings);
    assert.equal(withoutClock.moment, null);
    assert.equal(withoutClock.energyCurve, undefined);
    assert.equal(withoutClock.bpmRange, undefined);
    assert.deepEqual(withoutClock.preferredMoods, []);
    assert.deepEqual(withoutClock.reasons, []);
    assert.deepEqual(withoutClock, contextAt(23, 0, settings));

    assert.equal(contextAt(8, 0, settings, 'night').moment, 'night');
    assert.equal(contextAt(8, 0, { ...settings, moodText: 'atardecer' }).moment, 'afternoon');
});

test('mood reconoce frases con o sin acentos y conserva señales superpuestas', () => {
    const moodText = '¡DÍA LLUVIOSO! Lluvia nocturna, nostalgia y sonidos espaciales.';
    const settings = { ...defaultRadioSettings, moodText };
    const context = contextAt(8, 0, settings);
    assert.equal(normalizePhrase('¡BUENOS   DÍAS!'), 'buenos dias');
    assert.equal(context.id, 'rain');
    assert.equal(context.label, 'Lluvia');
    assert.deepEqual(context.mood.recognized.map(rule => rule.phrase), ['dia lluvioso', 'lluvia nocturna', 'lluvia', 'nocturna', 'nostalgia']);
    assert.deepEqual(context.mood.unknown, ['y', 'sonidos', 'espaciales']);
    assert.deepEqual(context.preferredMoods, ['melancolico', 'nocturno', 'tranquilo']);
    assert.equal(context.bpmRange, undefined);

    const manual = contextAt(8, 0, settings, 'morning');
    assert.equal(manual.id, 'morning');
    assert.ok(manual.reasons.includes('Mood de lluvia'));
    assert.deepEqual(manual.bpmRange, [105, 158]);
    assert.deepEqual(matchMood('tardecita', settings.dictionary).recognized, []);
});

test('un contexto elegido directo conserva sus criterios y gana sobre otro sugerido por el diccionario', () => {
    const first = { ...defaultCustomContext('road'), label: 'Carretera nocturna', shape: 'wave', preferredMoods: ['nocturno'] };
    const second = {
        ...defaultCustomContext('run'), label: 'Entrenamiento', energy: 0.8, shape: 'rising',
        bpmRange: [126, 164], preferredGenres: ['Rock'], preferredTags: ['gym'], preferredKeys: ['8b'],
        voice: 'instrumental', discovery: 0.7, variety: 0.85,
    };
    const source = {
        ...defaultRadioSettings,
        customContexts: [first, second],
        dictionary: [{ phrase: 'Carretera nocturna', target: 'context:road' }],
        moodText: 'Carretera noctúrna',
    };
    const automatic = contextAt(20, 0, normalizeRadioSettings(source));
    assert.equal(automatic.id, 'road');
    assert.deepEqual(automatic.preferredMoods, ['nocturno']);

    const explicit = contextAt(20, 0, normalizeRadioSettings({ ...source, customContextId: 'run' }), 'afternoon');
    assert.equal(explicit.id, 'run');
    assert.equal(explicit.moment, 'afternoon');
    assert.deepEqual(explicit.bpmRange, [126, 164]);
    assert.deepEqual(explicit.preferredKeys, ['8B']);
    assert.deepEqual(explicit.preferredGenres, ['Rock']);
    assert.deepEqual(explicit.preferredTags, ['gym']);
    assert.equal(explicit.voice, 'instrumental');
    assert.equal(explicit.variety, 0.85);
    assert.equal(explicit.discovery, 0.7);
});

test('las seis curvas se distinguen con valores acotados y mantienen su dirección', () => {
    const result = ['constant', 'rising', 'falling', 'wave', 'build', 'relax']
        .map(shape => curveEnergy({ energy: 0.5, shape }));
    assert.equal(new Set(result.map(JSON.stringify)).size, 6);
    assert.deepEqual(result[0], [0.5, 0.5, 0.5]);
    for (const index of [1, 4]) assert.ok(result[index][0] < result[index][1] && result[index][1] < result[index][2]);
    for (const index of [2, 5]) assert.ok(result[index][0] > result[index][1] && result[index][1] > result[index][2]);
    assert.ok(result[3][1] > result[3][0] && result[3][1] > result[3][2]);
    assert.equal(curveEnergy({ energy: 1, shape: 'rising' })[2], 1);
    assert.equal(curveEnergy({ energy: 0, shape: 'relax' })[2], 0);
});

test('preferencias antiguas, corruptas y borradas sobreviven a la normalización y guardado', () => {
    const normalized = normalizeRadioSettings({
        schedule: { morning: { startHour: 7, bpmRange: null }, night: { energy: 3 } },
        weights: { compatibility: -1, history: NaN },
        playlistIds: ['a', 'a', ' b ', null],
        downloadedOnly: 'true',
        customContextId: 'borrado',
        dictionary: [
            { phrase: 'PÁUSA', target: 'mood:tranquilo' },
            { phrase: 'pausa', targets: ['moment:night', 'mood:tranquilo', 'context:borrado'] },
        ],
        distanceWeights: { bpm: 2, key: 0 },
        bpmMargin: 1000,
        historyHalfLifeDays: 0,
    });
    const restored = normalizeRadioSettings(JSON.parse(JSON.stringify(normalized)));
    assert.deepEqual(restored, normalized);
    assert.deepEqual(restored.playlistIds, ['a', 'b']);
    assert.equal(restored.downloadedOnly, false);
    assert.equal(restored.customContextId, null);
    assert.equal(restored.schedule.morning.startMinute, 420);
    assert.equal(restored.schedule.morning.bpmRange, null);
    assert.equal(restored.schedule.night.energy, 1);
    assert.deepEqual(restored.dictionary, [{ phrase: 'pausa', targets: ['mood:tranquilo', 'moment:night'] }]);
    assert.equal(restored.distanceWeights.bpm, 1);
    assert.equal(restored.distanceWeights.key, 0);
    assert.equal(restored.weights.compatibility, 0);
    assert.equal(restored.weights.history, defaultRadioSettings.weights.history);
    assert.equal(restored.bpmMargin, 80);
    assert.equal(restored.historyHalfLifeDays, 1);
    assert.deepEqual(normalizeRadioSettings({ dictionary: [] }).dictionary, []);
    assert.equal(normalizeRadioSettings({ schedule: { morning: { startMinute: 720 } } }).schedule.morning.startMinute, 360);
});
