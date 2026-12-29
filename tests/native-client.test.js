const {test}=require('node:test');
const assert=require('node:assert/strict');
const {NativeMediaClient}=require('../native-client.js');
test('Groq credential save uses Native Messaging and returns presence only',async()=>{
 const r=runtime(),c=new NativeMediaClient(r),promise=c.storeGroqKey('synthetic-key');
 assert.equal(r.p.last.action,'groq_store_key');assert.equal(r.p.last.apiKey,'synthetic-key');
 r.p.onMessage.emit({id:r.p.last.id,type:'result',result:{configured:true}});
 assert.deepEqual(await promise,{configured:true});c.close();
});
function event(){const listeners=[];return {addListener:f=>listeners.push(f),emit:x=>listeners.forEach(f=>f(x))};}
function runtime(){const p={onMessage:event(),onDisconnect:event(),postMessage:m=>p.last=m,disconnect:()=>p.onDisconnect.emit()};return {p,connectNative:()=>p};}
test('Groq requests only descriptor and settings and discards cancelled late results',async()=>{
 const r=runtime(),c=new NativeMediaClient(r);let p=c.groqStatus();assert.equal(r.p.last.action,'groq_status');
 r.p.onMessage.emit({id:r.p.last.id,type:'result',result:{configured:true}});assert.deepEqual(await p,{configured:true});
 p=c.transcribeGroq({fingerprint:'hash',videoId:'123',secret:'never'},{model:'whisper-large-v3',timeoutSeconds:300});
 const id=r.p.last.id;assert.equal(r.p.last.action,'transcribe_groq');assert.equal(r.p.last.model,'whisper-large-v3');assert.equal(r.p.last.secret,undefined);
 c.cancel();await assert.rejects(p,/取消/);r.p.onMessage.emit({id,type:'result',result:{srt:'late'}});assert.equal(c.pending.size,0);c.close();
});
test('streams base64 chunks in order and resolves only final result',async()=>{
 const r=runtime(),c=new NativeMediaClient(r);const pending=c.readAsset('asset');const id=r.p.last.id;
 r.p.onMessage.emit({id,type:'chunk',sequence:0,data:'YWJj'});
 r.p.onMessage.emit({id,type:'chunk',sequence:1,data:'ZGVm'});
 r.p.onMessage.emit({id,type:'result',result:{name:'x.jpg',mime:'image/jpeg',size:6}});
 assert.deepEqual(await pending,{name:'x.jpg',mime:'image/jpeg',base64:'YWJjZGVm'});c.close();
});
test('out of order chunks and disconnect reject pending requests',async()=>{
 const r=runtime(),c=new NativeMediaClient(r);const pending=c.readAsset('asset');
 r.p.onMessage.emit({id:r.p.last.id,type:'chunk',sequence:2,data:'YWJj'});
 await assert.rejects(pending,/顺序/);
 const other=c.request('resolve',{url:'x'});r.p.onDisconnect.emit();await assert.rejects(other,/本机/);
});
test('PCM windows preserve metadata and reject invalid bounds before protocol request',async()=>{
 const r=runtime(),c=new NativeMediaClient(r);
 await assert.rejects(c.readPcmWindow('f',0,31),/30/);assert.equal(r.p.last,undefined);
 const pending=c.readPcmWindow('f',1,2);const id=r.p.last.id;
 r.p.onMessage.emit({id,type:'chunk',sequence:0,data:'AAAAAA=='});
 r.p.onMessage.emit({id,type:'result',result:{fingerprint:'f',start:1,duration:1/16000,sampleRate:16000,samples:1,size:4,encoding:'f32le'}});
 assert.equal((await pending).base64,'AAAAAA==');c.close();
});
test('PCM rejects oversized protocol chunks before accumulation',async()=>{
 const r=runtime(),c=new NativeMediaClient(r),pending=c.readPcmWindow('f',0,30);
 r.p.onMessage.emit({id:r.p.last.id,type:'chunk',sequence:0,data:'A'.repeat(349529)});
 await assert.rejects(pending,/上限/);c.close();
});
test('local cache reclaim and finish send fingerprint with explicit terminal status',async()=>{
 const r=runtime(),c=new NativeMediaClient(r),descriptor={fingerprint:'hash',videoId:'123'};
 let p=c.prepareLocalAudio(descriptor);assert.equal(r.p.last.action,'prepare_local_audio');assert.equal(r.p.last.videoId,'123');
 r.p.onMessage.emit({id:r.p.last.id,type:'result',result:descriptor});await p;
 p=c.finishLocalAudio(descriptor,'cancelled');assert.equal(r.p.last.status,'cancelled');
 r.p.onMessage.emit({id:r.p.last.id,type:'result',result:{finished:true}});await p;c.close();
});

test('speech detection forwards only the verified audio descriptor fields',async()=>{
 const r=runtime(),c=new NativeMediaClient(r),pending=c.detectSpeech({fingerprint:'hash',videoId:'123',platform:'douyin',secret:'private'});
 assert.equal(r.p.last.action,'detect_speech');assert.equal(r.p.last.secret,undefined);
 r.p.onMessage.emit({id:r.p.last.id,type:'result',result:{speechStatus:'none'}});assert.deepEqual(await pending,{speechStatus:'none'});c.close();
});

test('Rust PCM windows remain independent after later reads and reject non-finite samples',async t=>{
 const fs=require('node:fs'),path=require('node:path');
 t.mock.method(globalThis,'fetch',async name=>new Response(fs.readFileSync(path.resolve(__dirname,'..',name))));
 const r=runtime();r.getURL=name=>name;
 const c=new NativeMediaClient(r);
 async function window(value){
  const data=Buffer.alloc(8);data.writeFloatLE(value,0);data.writeFloatLE(0,4);
  const pending=c.readPcmWindow('file',1,2,true),id=r.p.last.id;
  for(const [sequence,part] of [data.subarray(0,3),data.subarray(3)].entries())
   r.p.onMessage.emit({id,type:'chunk',sequence,data:part.toString('base64')});
  r.p.onMessage.emit({id,type:'result',result:{fingerprint:'file',start:1,duration:2/16000,sampleRate:16000,samples:2,size:8,encoding:'f32le'}});
  return pending;
 }
 const a=await window(0.5),b=await window(0);
 assert.equal(a.meanSquare,0.125);
 assert.equal(b.meanSquare,0);
 assert.notEqual(a.bytes.buffer,b.bytes.buffer);
 assert.equal(new DataView(a.bytes.buffer,a.bytes.byteOffset).getFloat32(0,true),0.5);
 await assert.rejects(window(NaN),/无效样本/);
 await assert.rejects(window(Infinity),/无效样本/);
 c.close();
 await assert.rejects(c.readPcmWindow('file',1,2,true),/已关闭/);
});
