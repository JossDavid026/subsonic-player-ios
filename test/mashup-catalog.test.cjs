const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');

function harness() {
  const song = { id:'same-id', title:'Canción', artist:'Autor', size:4096, suffix:'wav' };
  const config = { appMode:'cloud', serverConfig:{url:'https://test.invalid',username:'uno',password:'secret'}, downloadWifiOnly:true };
  const net = {isOffline:false,isWifi:true};
  const local = new Map(), requests = [];
  const localLists = { playlists: [], loads: 0, async loadPlaylists() { this.loads++; } };
  const downloads = { async loadDownloads() {}, downloadedSongs:{}, downloadedPlaylists:{ p:{playlist:{id:'p',name:'Offline'},songs:[song]} } };
  const api = {
    async getPlaylists() { if (!net.isOffline) throw new Error('unreachable'); return []; },
    async getPlaylist() { throw new Error('unreachable'); },
    getStreamUrl(id) { return 'https://test.invalid/rest/stream?id=' + id; },
  };
  const store = state => ({ getState:() => state });
  const {MashupCatalog,catalogScope} = createLoader({
    '../../api/subsonic':{subsonicApi:api},
    '../../store/configStore':{useConfigStore:store(config)},
    '../../store/authStore':{useAuthStore:store({user:{email:'account@example.invalid'}})},
    '../../store/downloadStore':{useDownloadStore:store(downloads)},
    '../../store/libraryStore':{useLibraryStore:store({})},
    '../../store/localPlaylistStore':{useLocalPlaylistStore:store(localLists)},
    '../../store/networkStore':{useNetworkStore:store(net)},
    '../../services/CacheManager':{CacheManager:{async init(){},getLocalUri(id){return local.get(id);},
      validateDownload(id){return local.has(id);}, async downloadSong(media,url){
        requests.push({id:media.id,url}); local.set(media.id,'file:///' + media.id); return 4096;
      }}},
  })('src/features/mashup/catalog.ts');
  return {song,config,net,local,requests,downloads,localLists,catalog:new MashupCatalog(()=>{}),catalogScope};
}

test('catálogo usa snapshot descargado cuando la playlist no responde, incluida playlist vacía',async () => {
  const {catalog,downloads,song,net} = harness();
  assert.deepEqual((await catalog.playlists()).map(item => item.id),['p']);
  assert.deepEqual(await catalog.songs('p'),[song]);
  net.isOffline = true;
  downloads.downloadedPlaylists.p.songs=[];
  assert.deepEqual(await catalog.songs('p'),[]);
  await assert.rejects(catalog.songs('unknown'),/conexión/);
});

test('la descarga transitoria respeta Wi-Fi, reutiliza bytes y aísla IDs iguales de servidores distintos',async () => {
  const {song,catalog,config,net,requests,local,downloads,catalogScope} = harness();
  net.isOffline = true;
  await assert.rejects(catalog.audio(song),/conexión/);
  assert.equal(requests.length,0);
  net.isOffline = false;
  net.isWifi = false;
  await assert.rejects(catalog.audio(song),/Wi-Fi/);
  assert.equal(requests.length,0);
  net.isWifi = true;
  const first = await catalog.audio(song);
  assert.ok(requests[0].url.endsWith('id=same-id'));
  net.isWifi = false;
  assert.equal(await catalog.audio(song),first);
  assert.equal(requests.length,1);
  const before = catalogScope();
  config.serverConfig.password='rotated';
  assert.equal(catalogScope(),before);
  config.serverConfig.url='https://another.invalid';
  assert.notEqual(catalogScope(),before);
  net.isWifi = true;
  assert.notEqual(await catalog.audio(song),first);
  const revised = await catalog.audio({...song, size: 8192});
  assert.notEqual(revised,await catalog.audio(song));
  downloads.downloadedSongs[song.id]={song};
  local.set(song.id,'file:///stored.wav');
  assert.equal(await catalog.audio(song),'file:///stored.wav');
  assert.equal(requests.length,3);
});

test('la enumeración completa pagina por álbum y termina si el servidor repite la última página', async () => {
  const offsets=[];
  const getState=()=>({appMode:'cloud',isOffline:false,downloadedSongs:{},loadDownloads:async()=>{}});
  const {MashupCatalog}=createLoader({
    '../../api/subsonic':{subsonicApi:{
      getAlbums:async(_type,_limit,offset)=>{offsets.push(offset); return [{id:offset===0?'one':'two'}];},
      getAlbum:async id=>({songs:[{id:id+'-song'}]}),
    }},
    '../../store/configStore':{useConfigStore:{getState}}, '../../store/authStore':{useAuthStore:{getState}},
    '../../store/downloadStore':{useDownloadStore:{getState}}, '../../store/networkStore':{useNetworkStore:{getState}},
    '../../store/libraryStore':{useLibraryStore:{getState}}, '../../store/localPlaylistStore':{useLocalPlaylistStore:{getState}},
    '../../services/CacheManager':{CacheManager:{}},
  })('src/features/mashup/catalog.ts');
  const songs=await new MashupCatalog(()=>{}).songs(undefined,'',true);
  assert.deepEqual(songs.map(s=>s.id),['one-song','two-song']);
  assert.deepEqual(offsets,[0,1,2]);
});

test('el índice semántico lee las playlists locales una vez y respeta la selección por ID', async () => {
  const {catalog,config,localLists,song} = harness();
  config.appMode='local';
  localLists.playlists=['a','b','c'].map(id=>({id,name:'Noche',songs:[song]}));
  const seen=[];
  await catalog.visitPlaylistSongs(['a','c'],(list,tracks)=>seen.push([list.id,tracks[0].id]));
  assert.deepEqual(seen,[['a',song.id],['c',song.id]]);
  assert.equal(localLists.loads,1);
});
