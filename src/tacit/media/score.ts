/** Reviewable timed tablature. Suggested frets never assert a unique performed fingering. */
import { z } from 'zod'
import { CitationSchema } from '../execution/refs.ts'
import type { AudioNotes } from './runtime.ts'
export const PerformanceAnnotation = z.object({ start: z.number().nonnegative(), end: z.number().positive(), leftHand: z.string().max(1500),
  rightHand: z.string().max(1500), basis: z.enum(['observed', 'suggested', 'unknown']), citations: z.array(CitationSchema).max(12) }).strict()
export const SourceNotation = z.object({
  citations: z.array(CitationSchema).min(1).max(12),
  capo: z.number().int().min(0).max(12).optional(), tempoBpm: z.number().min(20).max(400).optional(),
  notes: z.array(z.object({ start: z.number().nonnegative(), end: z.number().positive(), string: z.number().int().min(1).max(6),
    fret: z.number().int().min(0).max(24) }).strict()).min(1).max(5000),
}).strict()
export const GuitarScoreSchema = z.object({ schema: z.literal('deeptacit.guitar-score.v1'), title: z.string().max(300), sourceId: z.string(), sourceHash: z.string(),
  analysisSourceId: z.string(), analysisHash: z.string(), durationSeconds: z.number().positive(), tuningLowToHigh: z.array(z.number().int()).length(6),
  tuningBasis: z.literal('assumed_standard'), capo: z.union([z.literal('unknown'), z.number().int().min(0).max(12)]),
  notationCitations: z.array(CitationSchema).default([]), timingBasis: z.enum(['audio_candidates', 'estimated_notation_alignment']).default('audio_candidates'), tempoCandidateBpm: z.number().min(20).max(400),
  notes: z.array(z.object({ audioIndex: z.number().int().nonnegative().optional(), start: z.number().nonnegative(), end: z.number().positive(), midi: z.number().int().min(40).max(100),
    string: z.number().int().min(1).max(6), fret: z.number().int().min(0).max(24), fingeringBasis: z.enum(['suggested', 'source_notation']), activation: z.number().min(0).max(1).optional() })).min(1).max(5000),
  annotations: z.array(PerformanceAnnotation).max(100), limitations: z.array(z.string()).min(1) }).strict()
export type GuitarScore = z.infer<typeof GuitarScoreSchema>
export function draftScore(input: { title: string; sourceId: string; sourceHash: string; analysisSourceId: string; analysisHash: string; audio: AudioNotes;
  notation?: z.infer<typeof SourceNotation>; indices?: number[]; annotations?: z.infer<typeof PerformanceAnnotation>[] }): GuitarScore {
  const tuning = [40, 45, 50, 55, 59, 64]
  if (input.notation && input.indices) throw new Error('谱面抄录与算法音符选择不能混作同一依据。')
  const annotations = input.annotations ?? []
  if (annotations.some(a => a.end <= a.start || a.end > input.audio.durationSeconds + .2)) throw new Error('演奏说明时间范围无效。')
  const base = { schema: 'deeptacit.guitar-score.v1', title: input.title, sourceId: input.sourceId, sourceHash: input.sourceHash,
    analysisSourceId: input.analysisSourceId, analysisHash: input.analysisHash, durationSeconds: input.audio.durationSeconds,
    tuningLowToHigh: tuning, tuningBasis: 'assumed_standard', annotations }
  if (input.notation) {
    const notation = SourceNotation.parse(input.notation), capo = notation.capo ?? 'unknown'
    const notes = notation.notes.map(n => ({ ...n, midi: tuning[6-n.string]! + n.fret + (typeof capo === 'number' ? capo : 0), fingeringBasis: 'source_notation' }))
      .sort((a, b) => a.start - b.start || a.string - b.string)
    if (notes.some(n => n.end <= n.start || n.end > input.audio.durationSeconds + .2)) throw new Error('谱面音符时间范围无效。')
    return GuitarScoreSchema.parse({ ...base, capo, notationCitations: notation.citations, timingBasis: 'estimated_notation_alignment',
      tempoCandidateBpm: notation.tempoBpm ?? (input.audio.tempoCandidateBpm || 120), notes,
      limitations: ['音符弦品来自视频内嵌谱面的视觉抄录候选，需独立核读，不代表实际演奏完全一致。',
        '品数相对变调夹；标准定弦为假设。变调夹未知时，MIDI暂按无变调夹回放，不能当作实音确认。',
        '原视频时间为谱面与算法候选的估计对齐，未听验；技法和拨弦动作按单独观察说明。', ...input.audio.limitations] })
  }
  let events = input.audio.events.filter(e => e.midi >= 40 && e.midi <= 88 && e.end > e.start && e.start < input.audio.durationSeconds)
  events.sort((a, b) => a.start - b.start || a.midi - b.midi)
  if (input.indices) {
    if (new Set(input.indices).size !== input.indices.length || input.indices.some(i => !events.some(e => e.index === i))) throw new Error('音符选择包含重复或不存在的可弹候选。')
    events = events.filter(e => input.indices!.includes(e.index))
  } else {
    const groups: typeof events[] = []
    for (const e of events) { const last = groups.at(-1); if (last && e.start - last[0]!.start < .065) last.push(e); else groups.push([e]) }
    events = groups.map(group => group.sort((a,b) => (b.activation + b.midi * .006) - (a.activation + a.midi * .006))[0]!)
  }
  if (!events.length || events.length > 5000) throw new Error('没有可编制的音高候选，或候选过多。')
  events.sort((a,b) => a.start - b.start || a.midi - b.midi)
  const choices = events.map(e => tuning.flatMap((open,i) => e.midi-open >= 0 && e.midi-open <= 24 ? [{ string: 6-i, fret: e.midi-open }] : []))
  const costs: number[][] = [], predecessors: number[][] = []
  choices.forEach((options,i) => { costs[i]=[]; predecessors[i]=[]; options.forEach((position,j) => {
    let best = i ? Infinity : Math.abs(position.fret-7)*.15, previous = 0
    if (i) choices[i-1]!.forEach((last,k) => { const cost = costs[i-1]![k]! + Math.abs(position.fret-last.fret)*.8 + Math.abs(position.string-last.string)*.6
      if (cost < best) { best=cost; previous=k } })
    costs[i]![j]=best; predecessors[i]![j]=previous
  }) })
  let selected = costs.at(-1)!.indexOf(Math.min(...costs.at(-1)!)); const fingers: {string:number;fret:number}[]=[]
  for(let i=choices.length-1;i>=0;i--) { fingers[i]=choices[i]![selected]!; selected=predecessors[i]![selected]! }
  return GuitarScoreSchema.parse({ schema:'deeptacit.guitar-score.v1', title:input.title, sourceId:input.sourceId, sourceHash:input.sourceHash,
    analysisSourceId:input.analysisSourceId, analysisHash:input.analysisHash, durationSeconds:input.audio.durationSeconds, tuningLowToHigh:tuning,
    tuningBasis:'assumed_standard', capo:'unknown', tempoCandidateBpm:Math.min(400,Math.max(20,input.audio.tempoCandidateBpm || 120)),
    notes:events.map((e,i) => ({ audioIndex:e.index,start:e.start,end:Math.min(e.end,input.audio.durationSeconds),midi:e.midi,...fingers[i],fingeringBasis:'suggested',activation:e.activation })), annotations,
    limitations:[...input.audio.limitations,'按标准EADGBE定弦推算可弹弦品；变调夹未知，实际定弦未确认，不能当作原演奏指法。',
      ...(input.indices ? [] : ['主奏采用起音分组、激活值和音区启发式选择；未分轨，可能混入伴奏或漏音。']),
      '按秒定位；节拍为估计，尚未听验。MIDI/MusicXML为编辑草案，不自动还原弯音曲线、实际拨弦及延音重叠。'] })
}
export function scoreMarkdown(s: GuitarScore) {
  const out=[`# ${s.title} · 吉他谱草案`,`**${s.timingBasis === 'estimated_notation_alignment' ? '视频谱面抄录候选' : '算法转录及推荐指法'}，尚未听验。** 标准定弦假设E A D G B e；变调夹：${s.capo === 'unknown' ? '未知' : '第 ' + s.capo + ' 品，谱中品数相对此位置'}。`,`时长 ${s.durationSeconds.toFixed(2)}s；节拍候选 ${s.tempoCandidateBpm.toFixed(1)} BPM。按原视频秒数定位。`]
  // A chord is one time column, not a sequence of separate string attacks.
  const columns: GuitarScore['notes'][] = []
  for (const note of [...s.notes].sort((a,b) => a.start-b.start || a.string-b.string)) {
    const last=columns.at(-1)
    if(last && last[0]!.start===note.start) last.push(note); else columns.push([note])
  }
  for(let i=0;i<columns.length;i+=12) { const notes=columns.slice(i,i+12); out.push('```text\n秒 '+notes.map(n=>n[0]!.start.toFixed(2).padStart(6)).join('')+'\n'+
    ['e','B','G','D','A','E'].map((name,string)=>name+'|'+notes.map(n=>String(n.find(note=>note.string===string+1)?.fret??'-').padStart(6,'-')).join('')+'|').join('\n')+'\n```') }
  out.push('## 左手与右手',...(s.annotations.length ? s.annotations.map(a=>`- ${a.end-a.start<.01 ? a.start.toFixed(3)+'s（采样帧）' : a.start.toFixed(2)+'–'+a.end.toFixed(2)+'s'} [${a.basis}] 左手：${a.leftHand||'未知'}；右手：${a.rightHand||'未知'}${a.citations.map(c => '\n  依据：' + c.sourceId + ' / ' + c.regionId + '「' + c.quote + '」').join('')}`):['尚无经过画面核读的手部说明；弦品是推算建议，拨弦方向未知。']),
    '## 谱面引用', ...(s.notationCitations.length ? s.notationCitations.map(c => c.sourceId + ' / ' + c.regionId + '「' + c.quote + '」') : ['算法音高候选；非原谱抄录']), '## 限制',...s.limitations.map(x=>'- '+x),`视频摘要：${s.sourceHash}`,`音高候选摘要：${s.analysisHash}`)
  return out.join('\n\n')+'\n'
}
const vlq=(v:number)=>{const b=[v&127];while((v>>>=7))b.unshift((v&127)|128);return b}
export function scoreMidi(s:GuitarScore) {
  const tempo=Math.round(60000000/s.tempoCandidateBpm), tick=(t:number)=>Math.round(t*s.tempoCandidateBpm/60*480)
  const events=s.notes.flatMap(n=>[{tick:tick(n.start),data:[0x90,n.midi,90]},{tick:Math.max(tick(n.start)+1,tick(n.end)),data:[0x80,n.midi,0]}]).sort((a,b)=>a.tick-b.tick||a.data[0]!-b.data[0]!)
  const track=[0,255,81,3,tempo>>16&255,tempo>>8&255,tempo&255,0,192,27];let at=0
  for(const e of events){track.push(...vlq(e.tick-at),...e.data);at=e.tick}track.push(0,255,47,0)
  const header=Buffer.from([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,0,0,0,0]);header.writeUInt32BE(track.length,18)
  return Buffer.concat([header,Buffer.from(track)])
}
const xml=(v:string)=>v.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!))
export function scoreMusicXml(s:GuitarScore) {
  const tick=(t:number)=>Math.round(t*s.tempoCandidateBpm/60*480),names=['C','C','D','D','E','F','F','G','G','A','A','B'];let cursor=0
  const notes=s.notes.map(n=>{const start=tick(n.start),end=Math.max(start+1,tick(n.end)),rest=start>cursor?`<note><rest/><duration>${start-cursor}</duration></note>`:start<cursor?`<backup><duration>${cursor-start}</duration></backup>`:'';cursor=end;const pc=n.midi%12
    return rest+`<note><pitch><step>${names[pc]}</step>${[1,3,6,8,10].includes(pc)?'<alter>1</alter>':''}<octave>${Math.floor(n.midi/12)-1}</octave></pitch><duration>${end-start}</duration><notations><technical><string>${n.string}</string><fret>${n.fret}</fret></technical></notations></note>`}).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><work><work-title>${xml(s.title)} — provisional</work-title></work><part-list><score-part id="P1"><part-name>Guitar TAB suggested</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>480</divisions><time><senza-misura/></time><clef><sign>TAB</sign><line>5</line></clef><staff-details><staff-lines>6</staff-lines></staff-details></attributes><direction><direction-type><words>定弦假设；节奏与指法为候选，弯音未还原</words></direction-type><sound tempo="${s.tempoCandidateBpm}"/></direction>${notes}</measure></part></score-partwise>`
}
