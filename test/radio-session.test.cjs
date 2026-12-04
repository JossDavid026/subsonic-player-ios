const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const tick = () => new Promise(resolve => setTimeout(resolve, 5));
async function until(condition) {
  for (let i = 0; i < 300; i++) { if (condition()) return; await tick(); }
  assert.fail('La sesión no alcanzó el estado esperado.');
}
const song = id => ({ id, title: id, album: 'Álbum', artist: 'Artista ' + id, duration: 150, genre: 'Disco', isDir: false, parent: '',
  path: 'file:///music/' + id + '.wav' });

function device() {
  const seed = song('seed');
  const songs = ['b','c','d','e','externa'].map(song);
  const storage = new Map();
  const calls = [];
  const playable = new Set([seed, ...songs].map(s => s.path));
  let identity = 'biblioteca-a';
  let transport, onPlayback, waitFor;
  const hold = () => {
    let release;
    const promise = new Promise(resolve => { release = resolve; });
    waitFor = promise;
    return () => { waitFor = undefined; release(); };
  };
  const config = { appMode: 'local', getCloudFingerprint: () => null };
  const listeners = [];
  const store = value => ({ getState: () => value, subscribe: listener => { listeners.push(listener); return () => {}; } });
  const player = { player: { currentSong: seed } };
  const playlistState = { playlists: [{ id:'p', name:'Lluvia de noche', updatedAt:1, songs:songs.slice(0,4) }] };
  const playlistListeners = [];
  class MashupCatalog {
    constructor(guard) { this.guard = guard; }
    localAudio(track) { return track.path; }
    async audio() { throw new Error('No se debe descargar'); }
    async songs(id) {
      const waiting = waitFor;
      if (waiting) await waiting;
      this.guard();
      return id === 'p' ? playlistState.playlists[0].songs : id === 'other' ? songs.slice(-1) : songs;
    }
    async playlists() { return [{ id: 'p', name: 'Lluvia de noche' }, { id: 'other', name: 'Otra' }]; }
    async visitPlaylistSongs(ids, visit, guard) {
      for (const list of await this.playlists()) {
        if (ids && !ids.includes(list.id)) continue;
        const entries = await this.songs(list.id);
        guard(); visit(list, entries);
      }
    }
  }
  const native = {
    subscribeRadioPlayback(fn) { onPlayback = fn; return () => {}; },
    async beginRadioPlayback(id) { transport = id; calls.push(['start',id]); },
    async endRadioPlayback(id) { calls.push(['stop',id]); transport = null; },
    async abandonRadioPlayback(id) { calls.push(['abandon',id]); transport = null; },
    async resumeRadioPlayback(id) { return transport === id; },
    async setRadioNext(id, track) { assert.equal(id, transport); calls.push(['next',track?.id ?? null]); },
  };
  function boot() {
    const loader = createLoader({
      'expo-crypto': { randomUUID: () => '00000000-0000-4000-8000-000000000001' },
      'react-native': { Platform: { isTV: false } },
      'expo-file-system/legacy': { getInfoAsync: async uri => ({ exists: playable.has(uri), isDirectory:false }) },
      '@react-native-async-storage/async-storage': { async getItem(k){return storage.get(k) ?? null;},
        async setItem(k,v){storage.set(k,v);}, async removeItem(k){storage.delete(k);} },
      '../../store/playerStore': { usePlayerStore:store(player) },
      '../../store/configStore': { useConfigStore:store(config) },
      '../../store/authStore': { useAuthStore:store({user:null}) },
      '../../store/downloadStore': { useDownloadStore:store({ loadDownloads:async()=>{},downloadedSongs:{} }) },
      '../../store/localPlaylistStore': { useLocalPlaylistStore:{subscribe:fn=>playlistListeners.push(fn)} },
      '../../store/libraryStore': { useLibraryStore:{subscribe:()=>{}} },
      '../../store/personalLibraryStore': { usePersonalLibraryStore:store({selections:{songs:[]}}) },
      '../../store/networkStore': { useNetworkStore:store({isOffline:true}) },
      '../../store/listeningStatsStore': { useListeningStatsStore:store({scope:'guest',years:{}}) },
      '../automix/native': { autoMix:undefined },
      '../mashup/native': { bridge:undefined }, '../mashup/catalog':{ MashupCatalog, catalogScope:()=>identity },
      './playback':native,
    });
    return loader('src/features/radio/runtime.ts').useRadio;
  }
  return { boot, seed, songs, calls, storage, playable, hold,
    editPlaylist(entries) {
      const prev = playlistState.playlists;
      playlistState.playlists = [{...prev[0],updatedAt:prev[0].updatedAt+1,songs:entries}];
      for (const fn of playlistListeners) fn(playlistState,{playlists:prev});
    },
    switchScope(value) { identity=value; for (const fn of listeners) fn({},{ }); },
    selectPaused(s) { player.player.currentSong=s; onPlayback({kind:'current',song:s}); },
    play(s) { player.player.currentSong=s; onPlayback({kind:'played',song:s}); },
    send(kind,s) { onPlayback({kind,song:s}); } };
}

test('sesión real de ranking offline, alternativas, rechazos y elección manual sobreviven a interrupciones', async t => {
  const d=device(), radio=d.boot(), get=radio.getState;
  t.after(()=>get().stop());
  await get().initialize();
  await get().configure({scope:'playlists',playlistIds:['p'],downloadedOnly:true});
  d.playable.delete(d.songs[3].path);
  await get().setMoment('night');
  await get().start();
  await until(()=>get().recommendations.length===3 && !get().busy);
  assert.deepEqual(new Set(get().recommendations.map(p=>p.song.id)),new Set(['b','c','d']));
  const alternative=get().recommendations[2].song;
  await get().choose(alternative.id);
  assert.deepEqual(d.calls.at(-1),['next',alternative.id]);
  assert.equal(get().recommendations[0].song.id,alternative.id);
  const chosen = JSON.parse(d.storage.get('@radio/1/biblioteca-a/session')).evaluation;
  assert.equal(chosen.selection,'manual');
  assert.equal(chosen.results[0].songId,alternative.id);
  assert.equal(chosen.context.moment,'night');
  assert.ok(chosen.results[0].evidence.missing.includes('bpm'));
  await get().reject();
  assert.ok(get().recommendations.every(p=>p.song.id!==alternative.id));
  const next=get().recommendations[0].song;
  d.send('completed',d.seed); d.play(next); d.send('repeat',next);
  await until(()=>!get().busy && get().recommendations.length>0 && !get().recommendations.some(p=>p.song.id===next.id));
  await get().like();
  const saved=JSON.parse(d.storage.get('@radio/1/biblioteca-a/session'));
  assert.equal(saved.current.id,next.id);
  assert.equal(saved.manualMoment,'night');
  assert.ok(saved.rejected.includes(alternative.id));
  assert.ok(saved.decisions.some(decision=>decision.to===alternative.id && decision.reasons.length));
  const restored=d.boot(), g=restored.getState;
  await g().initialize();
  await until(()=>g().active && !g().busy);
  assert.equal(g().manualMoment,'night');
  assert.equal(g().settings.downloadedOnly,true);
  assert.ok(g().recentEvents.some(e=>e.kind==='like' && e.song.id===next.id));
  assert.ok(!g().recommendations.some(p=>p.song.id===alternative.id));
  await g().clearHistory();
  assert.equal(g().active,false); assert.deepEqual(g().recentEvents,[]);
  assert.ok(d.storage.has('@radio/1/biblioteca-a/settings'));
  assert.ok(!d.storage.has('@radio/1/biblioteca-a/history'));
});

test('editar una playlist activa retira inmediatamente las candidatas eliminadas', async t => {
  const d=device(), get=d.boot().getState;
  t.after(()=>get().stop());
  await get().initialize();
  await get().configure({scope:'playlists',playlistIds:['p']});
  await get().start(); await until(()=>!get().busy && get().recommendations.length===3);
  d.editPlaylist([d.songs[3]]);
  await until(()=>!get().busy && get().recommendations.length===1);
  assert.deepEqual(get().recommendations.map(item=>item.song.id),['e']);
  assert.deepEqual(d.calls.at(-1),['next','e']);
});

test('al reabrir conserva la alternativa explícita hasta que cambia la canción o su alcance', async t => {
  const d=device(), initial=d.boot().getState;
  t.after(()=>initial().stop());
  await initial().initialize(); await initial().start();
  await until(()=>!initial().busy && initial().recommendations.length===3);
  const chosen=initial().recommendations[2].song.id;
  await initial().choose(chosen);
  const restored=d.boot().getState;
  t.after(()=>restored().stop());
  await restored().initialize(); await until(()=>restored().active && !restored().busy);
  assert.equal(restored().recommendations[0].song.id,chosen);
  await restored().configure({scope:'playlists',playlistIds:[]});
  assert.deepEqual(restored().recommendations,[]);
});

test('cambio de alcance mientras el catálogo responde tarde nunca instala una candidata antigua', async t => {
  const d=device(), radio=d.boot(), get=radio.getState;
  t.after(()=>get().stop());
  await get().initialize();
  await get().configure({scope:'playlists',playlistIds:['p']});
  const release=d.hold();
  await get().start();
  await until(()=>get().busy);
  const update=get().configure({playlistIds:['other']});
  await tick(); release(); await update;
  await until(()=>!get().busy);
  assert.deepEqual(get().recommendations.map(p=>p.song.id),['externa']);
  assert.deepEqual(d.calls.filter(x=>x[0]==='next' && x[1]).map(x=>x[1]),['externa']);
  d.switchScope('biblioteca-b');
  await until(()=>!get().active && d.calls.some(x=>x[0]==='abandon'));
  assert.deepEqual(get().recentEvents,[]);
  assert.equal(get().settings.scope,'library');
});

test('los recuentos locales reutilizan el diario original de la fuente y aplican decaimiento solo a señales explícitas', () => {
  const load=createLoader({'@react-native-async-storage/async-storage':{}});
  const {preferenceSignals}=load('src/features/radio/memory.ts');
  const {defaultRadioSettings}=load('src/features/radio/settings.ts');
  const now=1_800_000_000_000, target=song('a'), before=now-30*86_400_000;
  const years={2026:{tracks:{'uno:abc':{song:target,plays:3,lastAt:before},'dos:abc':{song:target,plays:80,lastAt:now}}}};
  const events=['skip','like','completed','partial'].map(kind=>({kind,song:target,at:before}));
  const result=preferenceSignals(events,now,defaultRadioSettings,years,'uno',[]);
  assert.equal(result.a.count,3); assert.equal(result.a.lastAt,before);
  assert.equal(result.a.likes,0.5); assert.equal(result.a.skips,2**-10);
  assert.equal(preferenceSignals([],now,defaultRadioSettings,years,'dos',[target]).a.likes,1);
  assert.deepEqual(Object.keys(preferenceSignals([],now,defaultRadioSettings,{},null,[])),[]);
});

test('el reproductor y el widget solo solicitan letras locales mientras suena Radio, incluso al refrescar', async () => {
  let privateRadio=true;
  const requests=[];
  const loader=createLoader({
    '../features/radio/playback':{isPrivateRadioPlayback:()=>privateRadio},
    '../services/LyricsService':{LyricsService:{songKey:s=>s.id,async fetchLyricsForSong(s,options){requests.push([s.id,options.allowNetwork]);return null;}}},
  });
  const {loadSong}=loader('src/store/lyricsStore.ts').useLyricsStore.getState();
  await loadSong(song('a'),true); await loadSong(song('a'),true,true);
  privateRadio=false; await loadSong(song('a'),true);
  assert.deepEqual(requests,[['a',false],['a',false],['a',true]]);
});

test('actualiza la próxima y registra un me gusta en la canción elegida estando en pausa', async t => {
  const d=device(), radio=d.boot(), get=radio.getState;
  await get().initialize();
  t.after(()=>get().stop());
  await get().start(); await until(()=>!get().busy && get().recommendations.length>0);
  const chosen=get().recommendations[0].song;
  d.selectPaused(chosen);
  await until(()=>!get().busy && get().recommendations.length>0 && get().recommendations[0].song.id!==chosen.id);
  assert.ok(!get().recentEvents.some(e=>e.kind==='played' && e.song.id===chosen.id));
  await get().like();
  assert.ok(get().likedSongIds.includes(chosen.id));
  assert.equal(get().recentEvents.find(e=>e.kind==='like').song.id,chosen.id);
  await get().like(false);
  assert.ok(!get().likedSongIds.includes(chosen.id));
  assert.ok(!JSON.parse(d.storage.get('@radio/1/biblioteca-a/history')).some(e=>e.kind==='like'));
});

test('un reescaneo SAF no traslada el gusto ni las apariciones a otra canción que heredó su ID', () => {
  const load=createLoader({'@react-native-async-storage/async-storage':{}});
  const {preferenceSignals}=load('src/features/radio/memory.ts');
  const {scoringSong,radioSongKey}=load('src/features/radio/identity.ts');
  const {defaultRadioSettings}=load('src/features/radio/settings.ts');
  const original=song('local-1'), renamed={...original,id:'local-23'}, reused={...original,path:'file:///another.wav'};
  const signals=preferenceSignals([{kind:'like',song:original,at:1000}],1000,defaultRadioSettings,{},null,[]);
  assert.equal(radioSongKey(original),scoringSong(renamed).id);
  assert.equal(renamed.id,'local-23'); assert.equal(signals[scoringSong(renamed).id].likes,1);
  assert.equal(signals[scoringSong(reused).id],undefined);
});
