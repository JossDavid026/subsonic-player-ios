// node test/radio-benchmark.cjs
const { performance } = require('node:perf_hooks');
const { createLoader } = require('./helpers/load-typescript.cjs');
const load = createLoader();
const { recommend } = load('src/features/radio/engine.ts');
const { toMashupTrack } = load('src/features/mashup/music.ts');
const { defaultRadioSettings: settings, getRadioContext } = load('src/features/radio/settings.ts');
const librarySize = 10000;
const now = 1800000000000;
const context = getRadioContext(settings, { hour: 8, minute: 30 });
function profile(id) {
  const bars = Array.from({length:80}, (_, n) => n * 2);
  return toMashupTrack({ id:String(id), title:'Pista '+id, artist:'Artista '+(id%103), album:'Disco '+(id%300),
    duration:160,genre:'Prueba',parent:'',isDir:false }, { audio_fingerprint:id.toString(16).padStart(64,'0'),
    analyzer_version:1, duration_secs:160, basic_status:'Complete',deep_status:'Complete',
    bpm:108+id%23, bpm_confidence:0.91,camelot:(1+id%12)+'A', key_confidence:0.86,
    downbeats_secs:bars,phrase_starts_secs:bars.filter((_,n)=>n%8===0),
    energy:bars.map((_,n)=>60+((n+id)%147)),vocal_activity:bars.map((_,n)=>(id+n*3)%152),
  },false);
}
const members = Array.from({length:librarySize},(_,id)=>id+1);
const seed = profile(0);
const elapsed = [];
const sizes = [];
let minOptions = 3, evaluations = 0;
for (let i=0;i<80;i++) {
  const offset = i*97 % (librarySize-32);
  const candidates = members.slice(offset,offset+32).map(id=>({track:profile(id),playlistNames:[]}));
  const request={seed, candidates,context,settings,sessionId:'bench-'+i,played:[seed.song],rejected:[],history:[],signals:{},now};
  const start=performance.now();
  const result=recommend(request);
  const duration=performance.now()-start;
  if (i>=10) {
    elapsed.push(duration); sizes.push(Buffer.byteLength(JSON.stringify(request)));
    minOptions=Math.min(minOptions,result.recommendations.length);
    evaluations+=result.evaluated;
  }
}
if(minOptions!==3 || evaluations!==70*32) throw new Error('Resultados incompletos');
elapsed.sort((a,b)=>a-b);
const kth = p => Number(elapsed[Math.ceil(elapsed.length*p)-1].toFixed(3));
console.log(JSON.stringify({environment:process.version,librarySize,measuredWindows:elapsed.length,
  candidatesPerWindow:32,evaluations,minOptions,p50ms:kth(0.5),p95ms:kth(0.95),maximumMs:kth(1),
  largestInputKiB:Math.round(Math.max(...sizes)/1024),processPeakRssMiB:Math.round(process.resourceUsage().maxRSS/1024)},null,2));
