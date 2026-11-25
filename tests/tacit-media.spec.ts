import { expect, test, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { bilibiliVideo, importBilibiliVideo, mediaFetch } from '../src/tacit/media/bilibili.ts'
import { audioNotes, AudioNotesSchema, videoFrames, type AudioNotes } from '../src/tacit/media/runtime.ts'
import { draftScore, scoreMidi, scoreMusicXml, scoreMarkdown } from '../src/tacit/media/score.ts'
import { guitarDownload, guitarResults } from '../src/tacit/media/delivery.ts'
import { bytesHash } from '../src/tacit/ingest/index.ts'
import { materialSetSnapshot, materialSnapshot, caseMaterials, materialPages } from '../src/tacit/domain/materials.ts'
import { Store } from '../src/app/store.ts'
import { Engine, type Policy } from '../src/core/index.ts'
import { domainDigest, DomainRepository } from '../src/tacit/domain/repository.ts'
import { mediaTools } from '../src/tacit/media/tools.ts'
import { domainTools } from '../src/tacit/domain/tools.ts'
import { domainTrigger } from '../src/tacit/domain/source.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import type { Runtime } from '../src/app/runtime.ts'
import type { Material } from '../src/tacit/execution/types.ts'
import { outbound, safeText, MASK } from '../src/tacit/data-policy.ts'
const signal = () => new AbortController().signal
const url = 'https://www.bilibili.com/video/BV18T4y1u7tN'
const publicDns = async () => ['8.8.8.8']
const fakeVideo = Buffer.concat([Buffer.from([0,0,0,20]), Buffer.from('ftypisom0000')])
test('media filenames and exact frame locators survive outbound inspection without exempting credential values', () => {
  expect(safeText('video-1.mp4')).toBe('video-1.mp4')
  const metadata={title:'video-1.mp4',frames:[{locator:'video-frame:seconds=4.035'}]}
  expect(outbound(metadata).value).toEqual(metadata)
  expect(JSON.parse(outbound({text:JSON.stringify(metadata)}).value.text)).toEqual(metadata)
  expect(() => outbound(metadata,['seconds=4.035'])).toThrow('敏感信息')
  expect(safeText('example007!Pass.mp4')).toContain(MASK)
  expect(outbound({locator:'video-frame:seconds=example007!Pass'}).value.locator).toContain(MASK)
  expect(outbound({locator:'video-frame:seconds=4.035&token=example007!Pass'}).value.locator).toContain(MASK)
})
test('exact score export metadata survives inspection while unknown values and known secrets remain protected', () => {
  const files=[{filename:'deeptacit-guitar-r2.json',contentType:'application/json; charset=utf-8'},
    {filename:'deeptacit-guitar-r2.md',contentType:'text/markdown; charset=utf-8'}]
  expect(outbound({files}).value.files).toEqual(files)
  expect(outbound({text:JSON.stringify({files})}).value.text).toBe(JSON.stringify({files}))
  expect(() => outbound({files},['deeptacit-guitar-r2'])).toThrow('敏感信息')
  expect(outbound({filename:'example007!Pass.json',contentType:'example007!Pass'}).value).toEqual({filename:MASK,contentType:MASK})
})
const audio = (overrides: Partial<AudioNotes> = {}): AudioNotes => ({ schema: 'deeptacit.audio-notes.v1', audioHash: 'a'.repeat(64),
  videoHash: 'b'.repeat(64), durationSeconds: 4, method: 'isolated-test', methodVersion: 'fixture', modelHash: 'c'.repeat(64),
  tempoCandidateBpm: 120, beatCandidatesSeconds: [0, .5, 1], limitations: ['未听验'], events: [
    {index:0,start:.5,end:1.2,midi:64,name:'E4',activation:.9,pitchBendCandidates:[]},
    {index:1,start:1,end:1.4,midi:66,name:'F#4',activation:.8,pitchBendCandidates:[]},
  ], ...overrides })
const score = () => draftScore({ title: '<Fixture & TAB>', sourceId:'video', sourceHash:'b'.repeat(64), analysisSourceId:'notes', analysisHash:'d'.repeat(64), audio: audio() })
function local() {
  const root = mkdtempSync(join(tmpdir(), 'tacit-media-')), blob = join(root,'source.mp4')
  writeFileSync(blob, fakeVideo)
  const source: Material = { id:'video', kind:'mp4', hash:bytesHash(fakeVideo), blob, title:'Synthetic video', paths:[], parents:[],
    importedAt:'2026-11-15T00:00:00Z', coverage:'partial', regions:[], images:[], links:[], attachments:[], warnings:[] }
  return {root,source,close:()=>rmSync(root,{recursive:true,force:true})}
}
test('Bilibili normalization strips tracking and preserves the requested part', () => {
  expect(bilibiliVideo(url+'?spm=anything&p=2#image')).toEqual({bvid:'BV18T4y1u7tN',page:2,url:url+'?p=2'})
  for(const value of ['http://www.bilibili.com/video/BV18T4y1u7tN',url+'?p=0',url+'?p=2&p=3',url+'/../private',
    'https://www.bilibili.com.evil.invalid/video/BV18T4y1u7tN','https://user@www.bilibili.com/video/BV18T4y1u7tN']) expect(()=>bilibiliVideo(value)).toThrow()
})
test('outbound requests reject private DNS, untrusted redirects, oversized and aborted bodies', async () => {
  const transport = vi.fn(async () => new Response('ok')) as unknown as typeof fetch
  await expect(mediaFetch('https://api.bilibili.com/test',signal(),100,{transport,addresses:async()=>['127.0.0.1']})).rejects.toThrow('非公网')
  expect(transport).not.toHaveBeenCalled()
  await expect(mediaFetch('https://api.bilibili.com/test',signal(),100,{addresses:publicDns,transport:async()=>new Response(null,{status:302,headers:{location:'https://localhost/'}})})).rejects.toThrow('域名范围')
  await expect(mediaFetch('https://api.bilibili.com/test',signal(),3,{addresses:publicDns,transport:async()=>new Response('oversize')})).rejects.toThrow('大小')
  await expect(mediaFetch('https://api.bilibili.com/test',signal(),3,{addresses:publicDns,transport:async()=>new Response('x',{headers:{'content-length':'30'}})})).rejects.toThrow('大小')
  const controller=new AbortController();controller.abort(new Error('cancelled'))
  await expect(mediaFetch('https://api.bilibili.com/test',controller.signal,10,{transport,addresses:publicDns})).rejects.toThrow('cancelled')
})
test('import snapshots contain hashes and canonical provenance but never signed CDN URLs; replay avoids network', async () => {
  const f=local(), signed='https://cdn.bilivideo.com/video?secret=temporary'
  let requests=0
  const network={addresses:publicDns,transport:async (raw: Parameters<typeof fetch>[0])=>{
    requests++; const path=new URL(String(raw)).pathname
    return path.includes('/view') ? Response.json({code:0,data:{title:'Synthetic',pages:[{page:1,cid:123,duration:4}]}})
      : path.includes('/playurl') ? Response.json({code:0,data:{quality:16,durl:[{url:signed}]}}) : new Response(fakeVideo)
  }}
  try {
    const one=await importBilibiliVideo(url+'?spm=tracking',f.root,signal(),network)
    const receipt=readFileSync(join(one.directory,'.receipt.json'),'utf8'), provenance=readFileSync(join(one.directory,'来源与版本.txt'),'utf8')
    expect(provenance).toContain(url);expect(provenance+receipt).not.toContain('secret');expect(one.reused).toBe(false)
    expect((await importBilibiliVideo(url,f.root,signal(),network)).reused).toBe(true);expect(requests).toBe(3)
    writeFileSync(join(one.directory,'video-1.mp4'),'tamper')
    await expect(importBilibiliVideo(url,f.root,signal(),network)).rejects.toThrow('摘要不一致')
  } finally{f.close()}
})
test('HTML media and provider failures leave no success receipt', async () => {
  const f=local()
  try {
    await expect(importBilibiliVideo(url,f.root,signal(),{addresses:publicDns,transport:async raw=>String(raw).includes('/view')
      ?Response.json({code:0,data:{pages:[{page:1,cid:123,duration:4}]}}):String(raw).includes('/playurl')
      ?Response.json({code:0,data:{durl:[{url:'https://cdn.bilivideo.com/file'}]}}):new Response('<html>login</html>')})).rejects.toThrow('不是可用MP4')
    expect(readdirSync(join(f.root,'media-imports')).flatMap(d=>readdirSync(join(f.root,'media-imports',d)))).not.toContain('.receipt.json')
    await expect(importBilibiliVideo(url,f.root,signal(),{addresses:publicDns,transport:async()=>Response.json({code:-403})})).rejects.toThrow('未取得视频')
  } finally{f.close()}
})
test('timestamped frame identity preserves identical pixels at distinct times and excludes derived inputs from snapshot', async () => {
  const f=local()
  try {
    const frames=await videoFrames(f.source,[1,2],join(f.root,'new-blobs'),signal(),async(file,args)=>{
      if(file==='ffprobe')return JSON.stringify({format:{duration:4},streams:[{codec_type:'video'}]})
      writeFileSync(args.at(-1)!,Buffer.from([255,216,255,1]));return ''
    })
    expect(frames[0]!.hash).toBe(frames[1]!.hash);expect(frames[0]!.id).not.toBe(frames[1]!.id)
    expect(frames[1]!.parents[0]!.locator).toBe('video-frame:seconds=2.000')
    expect(materialSetSnapshot([f.source,...frames])).toBe(materialSetSnapshot([f.source]))
    await expect(videoFrames(f.source,[4],f.root,signal(),async()=>JSON.stringify({format:{duration:4}}))).rejects.toThrow('时间点')
    writeFileSync(f.source.blob,'tamper')
    await expect(videoFrames(f.source,[1],f.root,signal())).rejects.toThrow('digest')
  } finally{f.close()}
})
test('audio candidates bind the exact audio and video digests and missing tracks cannot masquerade as analysis', async () => {
  const f=local()
  try {
    const run=async(file:string,args:string[])=>{
      if(file==='ffprobe')return JSON.stringify({format:{duration:4},streams:[{codec_type:'audio'}]})
      if(file==='ffmpeg'){writeFileSync(args.at(-1)!,Buffer.from('fixture-wav'));return ''}
      writeFileSync(args.at(-1)!,JSON.stringify(audio({videoHash:undefined,audioHash:bytesHash(Buffer.from('fixture-wav'))})));return ''
    }
    const notes=await audioNotes(f.source,join(f.root,'new-blobs'),signal(),run)
    expect(AudioNotesSchema.parse(JSON.parse(readFileSync(notes.material.blob,'utf8'))).videoHash).toBe(f.source.hash)
    expect(notes.material).toMatchObject({derived:true,kind:'audio_analysis',parents:[{sourceId:'video'}]})
    expect(readdirSync(join(f.root,'new-blobs')).some(x=>x.startsWith('.media-'))).toBe(false)
    await expect(audioNotes(f.source,f.root,signal(),async()=>JSON.stringify({format:{duration:4},streams:[]}))).rejects.toThrow('没有可解析音轨')
    await expect(audioNotes(f.source,f.root,signal(),async(file,args)=>file==='ffprobe'?run(file,args):file==='ffmpeg'?run(file,args):Promise.reject(new Error('dependency error')))).rejects.toThrow('本地音高分析未完成')
  } finally{f.close()}
})
test('TAB frets match pitch, duplicate selections fail and notation preserves capo instead of relabeling inference', () => {
  const s=score()
  for(const n of s.notes)expect(s.tuningLowToHigh[6-n.string]!+n.fret).toBe(n.midi)
  expect(()=>draftScore({title:'test',sourceId:'v',sourceHash:'a',analysisSourceId:'n',analysisHash:'b',audio:audio(),indices:[0,0]})).toThrow('重复')
  const n=draftScore({title:'notation',sourceId:'v',sourceHash:'a',analysisSourceId:'n',analysisHash:'b',audio:audio(),notation:{capo:3,tempoBpm:108,
    citations:[{sourceId:'vision',regionId:'r',quote:'Capo fret 3'}],notes:[{start:1,end:2,string:1,fret:7}]}})
  expect(n.notes[0]).toMatchObject({midi:74,fret:7,fingeringBasis:'source_notation'});expect(n.timingBasis).toBe('estimated_notation_alignment')
  expect(scoreMarkdown(n)).toContain('第 3 品');expect(scoreMarkdown(n)).toContain('Capo fret 3')
})
test('MIDI and MusicXML preserve timing, parse correctly and escape source titles', () => {
  const s=score(),m=scoreMidi(s),document=new JSDOM(scoreMusicXml(s),{contentType:'application/xml'}).window.document
  expect(m.subarray(0,4).toString()).toBe('MThd');expect(m.readUInt32BE(18)).toBe(m.length-22)
  expect(document.querySelector('parsererror')).toBeNull();expect(document.querySelector('work-title')!.textContent).toContain('<Fixture & TAB>')
  let cursor=0;const onsets:number[]=[]
  for(const node of document.querySelector('measure')!.children){
    if(node.tagName==='backup')cursor-=Number(node.querySelector('duration')!.textContent)
    if(node.tagName==='note'){if(node.querySelector('pitch'))onsets.push(cursor);cursor+=Number(node.querySelector('duration')!.textContent)}
  }
  expect(onsets).toEqual([480,960]);expect(scoreMusicXml(s)).toContain('<backup>')
})
function authorized() {
  const f=local(),store=new Store(join(f.root,'orchestrator.sqlite')), repository=new DomainRepository(store,{enqueue(){}} as never)
  const write=(id:string,kind:any,value:unknown,caseId='case')=>repository.write({key:id,objectId:id,kind,caseId,expectedRevision:repository.latest(caseId,id)?.revision??0,
    inputSnapshot:'initial',actor:'fixture',origin:'user',value})
  repository.authorize({id:'mandate',caseId:'case',sourceIds:['video'],objective:'guitar',operations:['read','propose','verify'],actor:'user',budgetId:'budget',active:true})
  write('case','case',{title:'guitar',objective:'guitar',scope:'',mandateId:'mandate'});write('video','material',f.source)
  const dispatch=repository.write({key:'dispatch',objectId:'dispatch',caseId:'case',kind:'matter',expectedRevision:0,inputSnapshot:'initial',actor:'user',origin:'user',value:{},
    event:{kind:'investigation.requested',mandateId:'mandate',actor:'user',source:'user',summary:'guitar'}})
  const event=repository.event('evt-'+domainDigest([dispatch.id,'investigation.requested']))!
  const policy:Policy={version:'fixture',paused:false,evalTimeoutMs:1000,admitsInferred:()=>true,revalidate:()=>true,gate:()=>({admissible:true,strength:'explicit',basis:{via:'listed'}})}
  const engine=new Engine({repo:store,policy:()=>policy,scope:{scope:()=>({listened:true,observed:true})},assessor:{request(){}},executor:{start(){},stop(){},deliver(){}},outbox:{send(){},status:()=>undefined,withdraw(){}}})
  engine.receive(domainTrigger(event));const decision=engine.decide(event.id,{kind:'accept',title:'guitar',scope:'fixture',name:'investigator',reason:'fixture'})
  const ticket=store.tickets.get(decision.ticketId!)!,assignment=ticket.assignments.at(-1)!,sessionId=workerSessionId(ticket.id)
  engine.assignmentStarted(ticket.id,assignment.id)
  repository.bind({ticketId:ticket.id,assignmentId:assignment.id,sessionId,caseId:'case',mandateId:'mandate',matterId:'guitar',role:'investigator',sourceIds:['video'],inputSnapshot:materialSnapshot(repository,'case',['video'])})
  const runtime={store,engine,machine:{stateDir:f.root},lifetime:signal()} as Runtime
  const context=()=>repository.context(sessionId,'read','read'),read=(source:Material)=>{for(const p of materialPages(source))repository.recordRead(context(),source.id,p.locator,p.hash)}
  const tools=mediaTools(runtime,repository,{} as never,{id:sessionId} as never,()=>caseMaterials(repository,'case').filter(m=>repository.sourceAllowed('mandate',m.id,new Set(),['video'])),true)
  const execute=async(name:string,args:unknown)=>{const t=tools.find(t=>t.name===name)!;return t.execute(t.schema.parse(args),signal())}
  const bytes=Buffer.from(JSON.stringify(audio({videoHash:f.source.hash}))),blob=join(f.root,'notes.json');writeFileSync(blob,bytes)
  const notes={...f.source,id:'notes',kind:'audio_analysis',hash:bytesHash(bytes),blob,derived:true,parents:[{sourceId:'video',locator:'audio-track:0'}],regions:[{id:'notes',locator:'audio:all',text:bytes.toString()}]}
  write('notes','material',notes)
  const input={key:'score',sourceId:'video',analysisSourceId:'notes',title:'guitar',expectedRevision:0}
  return {...f,store,repository,runtime,sessionId,ticket,write,read,context,execute,notes,input,close:()=>{store.close();f.close()}}
}
test('visual source notation needs audio metadata while algorithm transcription still requires unread pitch pages', async () => {
  const f=authorized()
  try {
    const summary={id:'analysis-summary',locator:'audio:metadata',text:JSON.stringify({durationSeconds:4,eventCount:2})}
    const notes={...f.notes,regions:[summary,{id:'notes-0',locator:'audio-note-indices:0-1',text:JSON.stringify(audio().events)}]}
    f.repository.write({key:'split-note-regions',objectId:'notes',kind:'material',caseId:'case',expectedRevision:1,
      inputSnapshot:'initial',actor:'fixture',origin:'user',value:notes})
    f.read({...notes,regions:[summary]})
    const frame={...f.source,id:'frame',kind:'jpg',derived:true,parents:[{sourceId:'video',locator:'video-frame:seconds=1.000'}]}
    const vision={...f.notes,id:'vision',kind:'vision',parents:[{sourceId:'frame',locator:'image'}],regions:[{id:'v',locator:'bbox:0,0,1,1',text:'Capo 3; string 1 fret 7'}]}
    f.write('frame','material',frame);f.write('vision','material',vision);f.read(vision)
    f.repository.recordRead(f.context(),'frame','image',frame.hash)
    await expect(f.execute('tacit_guitar_score',f.input)).rejects.toThrow('Read audio-note regions')
    const notation={capo:3,citations:[{sourceId:'vision',regionId:'v',quote:'Capo 3; string 1 fret 7'}],notes:[{start:1,end:2,string:1,fret:7}]}
    expect(await f.execute('tacit_guitar_score',{...f.input,notation})).toMatchObject({kind:'artifact',notes:1})
  }finally{f.close()}
})
test('authorized sessions can inspect exported bytes with the same scope checks, without claiming HTTP or musical verification', async () => {
  const f=authorized()
  try {
    f.read(f.notes)
    const saved=await f.execute('tacit_guitar_score',f.input) as {id:string}
    const before=f.repository.revisions('case').length
    const summary=await f.execute('tacit_guitar_score_read',{revisionId:saved.id,view:'exports',limit:8000}) as {text:string}
    const data=JSON.parse(summary.text)
    expect(data.basis).toBe('authenticated_download_export_generator')
    expect(data.files).toHaveLength(4)
    for(const file of data.files) {
      const download=guitarDownload(f.repository,'case',saved.id,file.format)
      expect(file.hash).toBe(bytesHash(download.bytes))
      expect(file.bytes).toBe(download.bytes.length)
    }
    const midiPage=await f.execute('tacit_guitar_score_read',{revisionId:saved.id,view:'exports',format:'mid',limit:8000}) as {text:string}
    const midi=JSON.parse(midiPage.text).files[0]
    expect(Buffer.from(midi.content,'hex').subarray(0,4).toString()).toBe('MThd')
    await expect(f.execute('tacit_guitar_score_read',{revisionId:saved.id,format:'md'})).rejects.toThrow('view=exports')
    await expect(f.execute('tacit_guitar_score_read',{revisionId:'other-case-revision',view:'exports'})).rejects.toThrow('Unknown authorized')
    expect(f.repository.revisions('case')).toHaveLength(before)
    f.repository.revoke('mandate')
    await expect(f.execute('tacit_guitar_score_read',{revisionId:saved.id,view:'exports'})).rejects.toThrow('authorized')
  }finally{f.close()}
})
test('score writes enforce scope, actual reads, immutable source digests, CAS, idempotence and revocation', async () => {
  const f=authorized()
  try {
    await expect(f.execute('tacit_guitar_score',f.input)).rejects.toThrow('Read audio-note')
    f.read(f.notes);const before=materialSnapshot(f.repository,'case',['video'])
    const one=await f.execute('tacit_guitar_score',f.input) as {id:string}
    expect(await f.execute('tacit_guitar_score',f.input)).toEqual(one)
    expect(materialSnapshot(f.repository,'case',['video'])).toBe(before)
    await expect(f.execute('tacit_guitar_score',{...f.input,key:'other'})).rejects.toThrow('revision conflict')
    await expect(f.execute('tacit_guitar_score',{...f.input,key:'foreign',sourceId:'foreign'})).rejects.toThrow('authorized')
    expect(guitarDownload(f.repository,'case',one.id,'mid').type).toBe('audio/midi')
    expect(()=>guitarDownload(f.repository,'foreign',one.id,'md')).toThrow('Unknown')
    expect(()=>guitarDownload(f.repository,'case',one.id,'html')).toThrow('Supported')
    expect(guitarResults(f.repository,'case')).toContain('下载六线谱与指法')
    f.repository.revoke('mandate');await expect(f.execute('tacit_guitar_score',{...f.input,key:'revoked',expectedRevision:1})).rejects.toThrow()
  }finally{f.close()}
})
test('observed hands and source notation require read image evidence, not metadata or an unrelated timestamp', async () => {
  const f=authorized()
  try {
    f.read(f.notes)
    const evidence={...f.notes,id:'vision',kind:'vision',parents:[{sourceId:'frame',locator:'image'}],regions:[{id:'v',locator:'bbox:0,0,1,1',text:'Capo 3; hand at fret 7'}]}
    const frame={...f.source,id:'frame',kind:'jpg',parents:[{sourceId:'video',locator:'video-frame:seconds=1.000'}],derived:true}
    f.write('frame','material',frame);f.write('vision','material',evidence);f.read(evidence)
    const citations=[{sourceId:'vision',regionId:'v',quote:'Capo 3; hand at fret 7'}]
    const annotated={...f.input,annotations:[{start:1,end:2,leftHand:'fret 7',rightHand:'unknown',basis:'observed',citations}]}
    await expect(f.execute('tacit_guitar_score',annotated)).rejects.toThrow('source-video images')
    f.repository.recordRead(f.context(),'frame','image',frame.hash)
    await expect(f.execute('tacit_guitar_score',{...annotated,annotations:[{...annotated.annotations[0],start:3,end:4}]})).rejects.toThrow('source-video images')
    const notation={capo:3,citations,notes:[{start:1,end:2,string:1,fret:7}]}
    expect(await f.execute('tacit_guitar_score',{...annotated,notation})).toMatchObject({kind:'artifact'})
  }finally{f.close()}
})


test('simultaneous imports of the same public URL share acquisition and leave an intact replayable receipt', async () => {
  const f=local();let requests=0
  try {
    const network={addresses:publicDns,transport:async(raw: Parameters<typeof fetch>[0])=>{
      requests++
      return String(raw).includes('/view')?Response.json({code:0,data:{title:'fixture',pages:[{page:1,cid:123,duration:4}]}}):String(raw).includes('/playurl')
        ?Response.json({code:0,data:{durl:[{url:'https://cdn.bilivideo.com/fixture'}]}}):new Response(fakeVideo)
    }}
    const [a,b]=await Promise.all([importBilibiliVideo(url,f.root,signal(),network),importBilibiliVideo(url+'?tracking=2',f.root,signal(),network)])
    expect(a).toEqual(b);expect(requests).toBe(3)
    expect((await importBilibiliVideo(url,f.root,signal(),network)).reused).toBe(true)
  }finally{f.close()}
})
test('TAB exports align simultaneous chord notes in one column and keep frame observations as samples', () => {
  const s=score()
  s.notes=[{...s.notes[0]!,start:1,end:2,string:1,fret:3,midi:67},
    {...s.notes[0]!,start:1,end:2,string:2,fret:1,midi:60},
    {...s.notes[0]!,start:2,end:3,string:3,fret:0,midi:55}]
  s.annotations=[{start:1.123,end:1.124,leftHand:'可见把位',rightHand:'未知',basis:'observed',citations:[]}]
  const text=scoreMarkdown(s),tab=text.split('```text\n')[1]!.split('\n```')[0]!
  expect(tab.split('\n')[0]).toBe('秒   1.00  2.00')
  expect(tab.split('\n')[1]).toBe('e|-----3------|')
  expect(tab.split('\n')[2]).toBe('B|-----1------|')
  expect(tab.split('\n')[3]).toBe('G|-----------0|')
  expect(text).toContain('1.123s（采样帧）')
})
test('cancellation before media headers are handled still cancels the response body', async () => {
  const controller=new AbortController();let cancel=0,started!:()=>void
  const entered=new Promise<void>(resolve=>{started=resolve})
  const downloading=mediaFetch('https://cdn.bilivideo.com/video',controller.signal,100,{addresses:publicDns,
    transport:async()=>new Response(new ReadableStream({start(){started()},cancel(){cancel++}}))})
  await entered;controller.abort(new Error('cancel stream'))
  await expect(downloading).rejects.toThrow('cancel stream');expect(cancel).toBe(1)
})
test('cancellation while reading a stalled media stream cancels the reader', async () => {
  const controller=new AbortController();let cancel=0,reading!:()=>void
  const entered=new Promise<void>(resolve=>{reading=resolve})
  const downloading=mediaFetch('https://cdn.bilivideo.com/video',controller.signal,100,{addresses:publicDns,
    transport:async()=>new Response(new ReadableStream({pull(){reading()},cancel(){cancel++}},{highWaterMark:0}))})
  await entered;controller.abort(new Error('cancel read'))
  await expect(downloading).rejects.toThrow('cancel read');expect(cancel).toBe(1)
})
