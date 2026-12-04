const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createLoader } = require('./helpers/load-typescript.cjs');
const song = { id:'s', title:'Pulso', duration:120, album:'Pulso', artist:'Autor', parent:'', isDir:false };
const profile = (hash, state, bpm) => ({audio_fingerprint:hash,analyzer_version:1,duration_secs:120,
  basic_status:'Complete',deep_status:state,bpm,bpm_confidence:0.87,camelot:null,downbeats_secs:[0,2,4],energy:state==='Pending'?[]:[40,80,120]});

test('la consulta parcial no espera al analizador y un reemplazo con el mismo URI/ID recibe el perfil de sus nuevos bytes', async () => {
  let raw=profile('a','Pending',100), finish;
  const calls=[];
  const native={ async cachedProfile(){calls.push('read'); return JSON.stringify(raw);},
    async begin(){}, async inspect(){calls.push('inspect'); await new Promise(r=>finish=r); raw=profile('a','Complete',100); return JSON.stringify({profile:raw});},
    cancel(){calls.push('cancel');}, release(){calls.push('release');} };
  const {RadioProfiles}=createLoader({'../mashup/native':{bridge:native}})('src/features/radio/profiles.ts');
  const provider=new RadioProfiles({localAudio:()=> 'file:///s.wav',audio:()=>assert.fail('download')},'scope','id');
  const partial=await provider.get(song);
  assert.equal(partial.analysis.state,'partial'); assert.equal(partial.analysis.bpm,100);
  const pending=provider.enrich([partial],true,()=>{});
  await new Promise(r=>setImmediate(r));
  assert.equal(provider.pending,1);
  assert.equal((await provider.get(song)).analysis.state,'partial');
  finish(); assert.equal(await pending,true);
  const complete=await provider.get(song);
  assert.equal(complete.analysis.state,'complete');
  await provider.enrich([complete],true,()=>{});
  raw=profile('b','Complete',131);
  const replaced=await provider.get(song);
  assert.equal(replaced.fingerprint,'b'); assert.equal(replaced.analysis.bpm,131);
  assert.equal(calls.filter(c=>c==='inspect').length,1);
  provider.close();
  assert.deepEqual(calls.slice(-2),['cancel','release']);
});

test('sin bytes ni perfil y sin red Radio entrega metadatos y no solicita una descarga', async () => {
  const {RadioProfiles}=createLoader({'../mashup/native':{bridge:{inspect:()=>assert.fail('analysis')}}})('src/features/radio/profiles.ts');
  const provider=new RadioProfiles({localAudio:()=>null,audio:()=>assert.fail('download')},'scope','id');
  const missing=await provider.get(song);
  assert.equal(missing.analysis.state,'unknown'); assert.equal(missing.analysis.bpm,null);
  assert.equal(await provider.enrich([missing],true,()=>{}),false);
  provider.close();
});
