'use strict';
/* ============================================================
   FyyTruetune — transkripsi audio -> partitur + piano roll + MIDI
   100% gratis, berjalan di browser (Web Audio API).
   ============================================================ */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];

/* ---------- State ---------- */
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const KEY_ROOTS = {C:0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11};
const state = {
  title: 'audio [music]',
  notes: [],            // {midi, start(sec), dur(sec), hand:'L'|'R', finger}
  chords: [],           // {name, time}
  tempo: 120, key: 'D', keyRoot: 2,
  duration: 30, playing: false, playStartCtx: 0, playOffset: 0,
  speed: 1, volume: 0.8, editMode: false, source: 'score',
  handFilter: 'both', difficulty: 'hard', lyrics: '',
  audioBuffer: null, audioURL: null, metronome: false, loop: false,
  rhColor: '#4da3ff', lhColor: '#2ee6a8', fingers: true, sustain: true,
  selected: null, projects: JSON.parse(localStorage.getItem('fyy_projects') || '[]'),
};
let actx = null, masterGain = null, scheduled = [], rafId = null, metroTimer = null;
const PX_PER_SEC = 46, ROLL_TOP = 36, ROW_H = 15, MIN_MIDI = 36, MAX_MIDI = 96;

function ctx(){ if(!actx){ actx = new (window.AudioContext||window.webkitAudioContext)(); masterGain = actx.createGain(); masterGain.gain.value = state.volume; masterGain.connect(actx.destination);} if(actx.state==='suspended') actx.resume(); return actx; }
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.remove('hidden'); clearTimeout(t._h); t._h=setTimeout(()=>t.classList.add('hidden'),2600); }
function fmtTime(s){ s=Math.max(0,Math.floor(s)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
function midiName(m){ return NOTE_NAMES[((m%12)+12)%12] + (Math.floor(m/12)-1); }
function saveProjects(){ localStorage.setItem('fyy_projects', JSON.stringify(state.projects.slice(0,20))); renderRecent(); }
function addProject(){ const p={title:state.title, notes:state.notes, chords:state.chords, tempo:state.tempo, key:state.key, duration:state.duration, ts:Date.now()}; state.projects = [p, ...state.projects.filter(x=>x.title!==p.title)]; saveProjects(); }

/* ---------- Lagu contoh (D–G–A–D–Bm, mirip referensi) ---------- */
function loadDemo(){
  state.title='audio [music]'; $('#songTitle').value=state.title;
  state.tempo=120; state.key='D'; state.keyRoot=2; state.duration=30; state.lyrics='';
  const beat=60/state.tempo, bar=beat*4;
  const prog=[{c:'D',r:62,bass:50},{c:'G',r:67,bass:43},{c:'A',r:69,bass:45},{c:'D',r:62,bass:50},{c:'Bm',r:59,bass:47},{c:'G',r:67,bass:43}];
  state.notes=[]; state.chords=[];
  const triad={D:[62,66,69],G:[67,71,74],A:[69,73,76],Bm:[59,62,66]};
  const bass={D:50,G:43,A:45,Bm:47};
  const mel={D:[74,78,81,78],G:[79,83,86,83],A:[81,85,88,85],Bm:[78,81,85,81]};
  prog.forEach((p,i)=>{
    const t0=i*bar; state.chords.push({name:p.c,time:t0});
    triad[p.c].forEach((m,j)=> state.notes.push({midi:m,start:t0+j*beat*0.5,dur:beat*0.9,hand:'L',finger:5}));
    state.notes.push({midi:bass[p.c],start:t0,dur:beat*1.8,hand:'L',finger:5});
    state.notes.push({midi:bass[p.c]+7,start:t0+beat*2,dur:beat*1.8,hand:'L',finger:5});
    mel[p.c].forEach((m,j)=> state.notes.push({midi:m,start:t0+j*beat,dur:beat*0.85,hand:'R',finger:[1,2,3,5][j%4]}));
  });
  state.duration=prog.length*bar;
  sortNotes(); refreshAll(); addProject();
  toast('Lagu contoh dimuat — tekan ▶ untuk memutar');
}
function sortNotes(){ state.notes.sort((a,b)=>a.start-b.start||a.midi-b.midi); }

/* ---------- Render: Piano Roll ---------- */
function visibleNotes(){
  let n = state.notes;
  if(state.handFilter==='L') n=n.filter(x=>x.hand==='L');
  if(state.handFilter==='R') n=n.filter(x=>x.hand==='R');
  if(state.difficulty==='easy') n=n.filter(x=>x.dur>=0.35);
  if(state.difficulty==='medium') n=n.filter(x=>x.dur>=0.18);
  return n;
}
function drawRoll(){
  const cv=$('#rollCanvas'), inner=$('#rollInner');
  const W=Math.max($('#rollScroll').clientWidth, state.duration*PX_PER_SEC+80);
  const H=(MAX_MIDI-MIN_MIDI+1)*ROW_H+ROLL_TOP;
  cv.width=W; cv.height=H; cv.style.width=W+'px'; cv.style.height=H+'px';
  inner.style.width=W+'px'; inner.style.height=H+'px';
  const g=cv.getContext('2d');
  g.fillStyle='#0b0b0b'; g.fillRect(0,0,W,H);
  // grid bar + beat
  const beat=60/state.tempo;
  for(let t=0;t<=state.duration;t+=beat){
    const x=t*PX_PER_SEC;
    g.strokeStyle = Math.abs(t%(beat*4))<0.01 ? '#2c2c2c' : '#1a1a1a';
    g.beginPath(); g.moveTo(x,ROLL_TOP); g.lineTo(x,H); g.stroke();
  }
  // baris nada
  for(let m=MIN_MIDI;m<=MAX_MIDI;m++){
    const y=ROLL_TOP+(MAX_MIDI-m)*ROW_H;
    const black=[1,3,6,8,10].includes(m%12);
    g.fillStyle=black?'#101010':'#131313'; g.fillRect(0,y,W,ROW_H);
    g.strokeStyle='#1e1e1e'; g.beginPath(); g.moveTo(0,y); g.lineTo(W,y); g.stroke();
    if(m%12===0){ g.fillStyle='#666'; g.font='9px sans-serif'; g.fillText('C'+(m/12-1),4,y+11); }
  }
  // not
  visibleNotes().forEach(n=>{
    const x=n.start*PX_PER_SEC, y=ROLL_TOP+(MAX_MIDI-n.midi)*ROW_H+1.5, w=Math.max(6,n.dur*PX_PER_SEC-1.5);
    g.fillStyle = n.hand==='R' ? state.rhColor : state.lhColor;
    g.globalAlpha=.92; roundRect(g,x,y,w,ROW_H-3,3); g.fill();
    g.globalAlpha=1;
    if(state.fingers && n.finger){ g.fillStyle='#0a0a0a'; g.font='bold 9px sans-serif'; g.fillText(n.finger,x+3,y+10); }
    if(state.selected===n){ g.strokeStyle='#fff'; g.lineWidth=2; roundRect(g,x,y,w,ROW_H-3,3); g.stroke(); }
  });
  // label akor
  const cl=$('#chordLabels'); cl.innerHTML='';
  state.chords.forEach(c=>{
    const d=document.createElement('div'); d.className='chord-tag'; d.textContent=c.name;
    d.style.left=(c.start!==undefined?c.start*PX_PER_SEC:c.time*PX_PER_SEC)+'px'; d.style.top='8px'; cl.appendChild(d);
  });
}
function roundRect(g,x,y,w,h,r){ g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }

/* ---------- Render: Partitur (SVG) ---------- */
function drawSheet(){
  const svg=$('#sheetSvg'); const W=1200, top=70, gap=110;
  const notes=visibleNotes();
  const beat=60/state.tempo, barDur=beat*4;
  const bars=Math.max(1,Math.ceil(state.duration/barDur));
  const perBar=Math.ceil(bars/2);
  let s=`<rect width="${W}" height="340" fill="#f4f1ea"/>`;
  const staffY=(row)=> top+row*gap;
  const x0=70, x1=1170, bw=(x1-x0)/perBar;
  const midiToY=(m,base)=> base - (m-60)*3.2;
  for(let row=0;row<2;row++){
    const base=staffY(row);
    for(let i=0;i<5;i++){ s+=`<line x1="${x0}" y1="${base+i*9}" x2="${x1}" y2="${base+i*9}" stroke="#222" stroke-width="1"/>`; }
    s+=`<text x="${x0-34}" y="${base+30}" font-size="44" fill="#111">${row===0?'𝄞':'𝄢'}</text>`;
    s+=`<text x="${x0-30}" y="${base-14}" font-size="12" fill="#111">${row===0?'♯♯':'♯♯'}</text>`;
    for(let b=0;b<perBar;b++){ const bx=x0+b*bw; s+=`<line x1="${bx}" y1="${base}" x2="${bx}" y2="${base+36}" stroke="#333" stroke-width="1"/>`; }
    s+=`<line x1="${x1}" y1="${base}" x2="${x1}" y2="${base+36}" stroke="#111" stroke-width="2.5"/>`;
  }
  // label akor + tempo
  s+=`<text x="${x0}" y="${top-34}" font-size="15" font-weight="bold" fill="#111">♩= ${state.tempo}</text>`;
  state.chords.forEach(c=>{
    const bar=Math.floor(c.time/barDur), row=bar<perBar?0:1, b=bar%perBar;
    s+=`<text x="${x0+b*bw+8}" y="${staffY(row)-10}" font-size="14" font-weight="bold" fill="#111">${c.name}</text>`;
  });
  // nomor birama
  for(let b=0;b<bars;b++){ const row=b<perBar?0:1, bb=b%perBar; s+=`<text x="${x0+bb*bw+4}" y="${staffY(row)-24}" font-size="10" fill="#555">${b+1}</text>`; }
  // not (treble = R, bass = L)
  notes.forEach(n=>{
    const bar=Math.floor(n.start/barDur), row=n.hand==='R'?0:1, b=bar%perBar;
    const x=x0+b*bw+((n.start%barDur)/barDur)*bw+8;
    const base=staffY(row)+(row===0?18:18);
    const y=midiToY(n.midi,base)+(n.hand==='L'?26:0);
    const stemY=y-26;
    s+=`<ellipse cx="${x}" cy="${y}" rx="6" ry="4.4" fill="#111" transform="rotate(-18 ${x} ${y})"/>`;
    s+=`<line x1="${x+5.5}" y1="${y}" x2="${x+5.5}" y2="${stemY}" stroke="#111" stroke-width="1.4"/>`;
    if(n.dur>beat*0.75) s+=`<line x1="${x+5.5}" y1="${stemY}" x2="${x+16}" y2="${stemY}" stroke="#111" stroke-width="1.4"/>`;
    if(state.fingers&&n.finger) s+=`<text x="${x-3}" y="${y+16}" font-size="9" fill="#0e9f7a" font-weight="bold">${n.finger}</text>`;
  });
  // garis playhead di partitur
  svg.innerHTML=s;
}

/* ---------- Render: Keyboard ---------- */
function buildKeyboard(){
  const kb=$('#keyboard'); kb.innerHTML='';
  const start=36, end=84; let whites=[];
  for(let m=start;m<=end;m++) if(![1,3,6,8,10].includes(m%12)) whites.push(m);
  whites.forEach(m=>{
    const d=document.createElement('div'); d.className='key-white'; d.dataset.midi=m;
    if(m%12===0) d.innerHTML=`<span class="key-label">C${m/12-1}</span>`;
    d.addEventListener('pointerdown',()=>playNote(m,0.5));
    kb.appendChild(d);
  });
  const wPct=100/whites.length;
  for(let m=start;m<=end;m++){
    if(![1,3,6,8,10].includes(m%12)) continue;
    const idx=whites.filter(w=>w<m).length;
    const d=document.createElement('div'); d.className='key-black'; d.dataset.midi=m;
    d.style.left=(idx*wPct)+'%';
    d.addEventListener('pointerdown',()=>playNote(m,0.5));
    kb.appendChild(d);
  }
}
function highlightKeys(active){
  $$('#keyboard [data-midi]').forEach(k=> k.classList.toggle('active', active.has(+k.dataset.midi)));
}

/* ---------- Audio: synth piano sederhana ---------- */
function playNote(midi, dur=0.4, when=0, vel=0.5){
  const c=ctx(), t=c.currentTime+when;
  const f=440*Math.pow(2,(midi-69)/12);
  const o=c.createOscillator(), o2=c.createOscillator(), g=c.createGain();
  o.type='triangle'; o.frequency.value=f; o2.type='sine'; o2.frequency.value=f*2;
  const g2=c.createGain(); g2.gain.value=0.25;
  g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(vel,t+0.012);
  g.gain.exponentialRampToValueAtTime(0.001,t+Math.max(dur, state.sustain?1.2:0.35));
  o.connect(g); o2.connect(g2); g2.connect(g); g.connect(masterGain);
  o.start(t); o2.start(t); o.stop(t+Math.max(dur,1.3)); o2.stop(t+Math.max(dur,1.3));
  return {osc:o,osc2:o2,gain:g,stop:t+Math.max(dur,1.3)};
}

/* ---------- Playback ---------- */
function currentTime(){ return state.playing ? state.playOffset + (ctx().currentTime-state.playStartCtx)*state.speed : state.playOffset; }
function play(){
  if(state.playing) return pause();
  ctx(); state.playing=true; state.playStartCtx=ctx().currentTime;
  $('#playBtn').textContent='⏸';
  const from=state.playOffset;
  scheduled = state.notes.filter(n=>n.start+n.dur>from).map(n=>{
    const when=(n.start-from)/state.speed;
    const v=playNote(n.midi, n.dur/state.speed, when);
    return {...v, midi:n.midi, start:n.start, end:n.start+n.dur};
  });
  if(state.source==='orig' && state.audioURL){ const a=$('#origAudio'); a.currentTime=from; a.playbackRate=state.speed; a.play().catch(()=>{}); }
  if(state.metronome) startMetronome();
  tick();
}
function pause(){
  state.playOffset=currentTime(); state.playing=false;
  $('#playBtn').textContent='▶';
  scheduled.forEach(s=>{ try{s.osc.stop();s.osc2.stop();}catch(e){} }); scheduled=[];
  if(state.metroTimer){ clearInterval(state.metroTimer); state.metroTimer=null; }
  $('#origAudio').pause(); cancelAnimationFrame(rafId);
}
function startMetronome(){
  const beat=60/state.tempo/state.speed; let b=0;
  state.metroTimer=setInterval(()=>{ playNote(b%4===0?88:76,0.05,0,0.25); b++; }, beat*1000);
}
function tick(){
  if(!state.playing) return;
  const t=currentTime();
  if(t>=state.duration){ if(state.loop){ state.playOffset=0; pause(); play(); } else { pause(); state.playOffset=0; updateTime(); } return; }
  updateTime();
  const active=new Set(scheduled.filter(s=>t>=s.start&&t<=s.end).map(s=>s.midi));
  highlightKeys(active);
  $('#playheadRoll').style.left=(t*PX_PER_SEC)+'px';
  const sheetW=$('#sheetPage').clientWidth||1200;
  $('#playheadSheet').style.left=(70+(t/state.duration)*(sheetW-140))+'px';
  rafId=requestAnimationFrame(tick);
}
function updateTime(){ $('#timeLabel').textContent=fmtTime(currentTime())+' / '+fmtTime(state.duration); }
function refreshAll(){ drawRoll(); drawSheet(); updateTime(); $('#tempoVal').textContent=state.tempo; $('#keyVal').textContent=state.key; $('#transposeInfo').textContent='Kunci saat ini: '+state.key; }

/* ---------- Analisis audio -> not (pitch detection) ---------- */
function analyzeBuffer(buf, onProgress){
  return new Promise(resolve=>{
    const sr=buf.sampleRate, ch=buf.getChannelData(0);
    const win=Math.floor(sr*0.09), hop=Math.floor(sr*0.045);
    const notes=[]; let prev=null, prevStart=0;
    const total=Math.floor((ch.length-win)/hop);
    for(let i=0;i<total;i++){
      const off=i*hop; let energy=0;
      for(let j=0;j<win;j+=4) energy+=ch[off+j]*ch[off+j];
      energy=Math.sqrt(energy/(win/4));
      let midi=null;
      if(energy>0.02){
        // autokorelasi sederhana
        let best=0,bestLag=0;
        const minLag=Math.floor(sr/800), maxLag=Math.floor(sr/80);
        for(let lag=minLag;lag<maxLag;lag++){
          let sum=0; for(let j=0;j<win-lag;j+=2) sum+=ch[off+j]*ch[off+j+lag];
          if(sum>best){best=sum;bestLag=lag;}
        }
        if(bestLag>0){ const f=sr/bestLag; midi=Math.round(69+12*Math.log2(f/440)); if(midi<36||midi>96) midi=null; }
      }
      const t=off/sr;
      if(midi!==prev){
        if(prev!==null) notes.push({midi:prev,start:prevStart,dur:Math.max(0.09,t-prevStart),hand:prev>=60?'R':'L',finger:prev>=60?3:5});
        prev=midi; prevStart=t;
      }
      if(i%40===0 && onProgress) onProgress(i/total);
    }
    if(prev!==null) notes.push({midi:prev,start:prevStart,dur:0.2,hand:prev>=60?'R':'L',finger:prev>=60?3:5});
    // deteksi akor kasar tiap 2 detik dari nada terbawah
    const chords=[]; const roots={0:'C',2:'D',4:'E',5:'F',7:'G',9:'A',11:'B'};
    for(let t=0;t<buf.duration;t+=2){
      const low=notes.filter(n=>n.start>=t&&n.start<t+2).sort((a,b)=>a.midi-b.midi)[0];
      if(low) chords.push({name:roots[low.midi%12]||'C',time:t});
    }
    resolve({notes:notes.filter(n=>n.dur>0.08), chords, duration:buf.duration});
  });
}
async function handleAudioFile(file){
  showProgress(true,0,'Membaca file…');
  try{
    const ab=await file.arrayBuffer();
    if(/\.(mid|midi)$/i.test(file.name)){ const r=parseMidi(ab); state.notes=r.notes; state.chords=r.chords; state.duration=r.duration; }
    else{
      const c=ctx(); const buf=await c.decodeAudioData(ab);
      state.audioBuffer=buf; state.audioURL=URL.createObjectURL(file); $('#origAudio').src=state.audioURL;
      showProgress(true,0.1,'Menganalisis nada…');
      const r=await analyzeBuffer(buf,p=>showProgress(true,0.1+p*0.85,'Menganalisis nada… '+Math.round(p*100)+'%'));
      state.notes=r.notes; state.chords=r.chords; state.duration=r.duration;
    }
    state.title=file.name.replace(/\.[^.]+$/,''); $('#songTitle').value=state.title;
    sortNotes(); refreshAll(); addProject(); showProgress(false);
    toast('Transkripsi selesai: '+state.notes.length+' not terdeteksi');
  }catch(e){ showProgress(false); toast('Gagal memproses file. Coba format MP3/WAV/MID.'); }
}
function showProgress(show,pct,txt){ $('#progressWrap').classList.toggle('hidden',!show); if(show){ $('#progressFill').style.width=(pct*100)+'%'; $('#progressText').textContent=txt; } }

/* ---------- Parser MIDI sederhana ---------- */
function parseMidi(ab){
  const dv=new DataView(ab); let p=8; const readVar=()=>{let v=0;while(true){const b=dv.getUint8(p++);v=(v<<7)|(b&0x7f);if(!(b&0x80))break;}return v;};
  const notes=[],chords=[]; let fmt=dv.getUint16(4), ntrks=dv.getUint16(6);
  let tempo=120, div=480, absT=0, running=0; const active={};
  for(let tr=0;tr<ntrks;tr++){
    p+=4; const len=dv.getUint32(p); p+=4; const end=p+len; absT=0;
    while(p<end){
      const dt=readVar(); absT+=dt;
      let st=dv.getUint8(p);
      if(st<0x80){ st=running; } else { p++; running=st; }
      if(st===0xFF){ const type=dv.getUint8(p++); const l=readVar(); if(type===0x51){ const us=(dv.getUint8(p)<<16)|(dv.getUint8(p+1)<<8)|dv.getUint8(p+2); tempo=60000000/us; } p+=l; }
      else if(st===0xF0||st===0xF7){ const l=readVar(); p+=l; }
      else{
        const nch=(st&0xF0)===0xC0||(st&0xF0)===0xD0?1:2;
        const d1=dv.getUint8(p), d2=nch>1?dv.getUint8(p+1):0; p+=nch;
        const tSec=absT/div*(60/tempo);
        if((st&0xF0)===0x90&&d2>0) active[d1]={start:tSec,vel:d2};
        if(((st&0xF0)===0x80)||((st&0xF0)===0x90&&d2===0)){
          const a=active[d1]; if(a){ notes.push({midi:d1,start:a.start,dur:Math.max(0.1,tSec-a.start),hand:d1>=60?'R':'L',finger:d1>=60?3:5}); delete active[d1]; }
        }
      }
    }
    p=end;
  }
  const duration=notes.length?Math.max(...notes.map(n=>n.start+n.dur))+1:30;
  return {notes,chords,duration};
}

/* ---------- Export ---------- */
function downloadBlob(blob,name){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),2000); }
function exportMidi(){
  const div=480, tempoUs=Math.round(60000000/state.tempo);
  const events=[];
  state.notes.forEach(n=>{ events.push({t:Math.round(n.start/(60/state.tempo)*div),type:'on',midi:n.midi,vel:90}); events.push({t:Math.round((n.start+n.dur)/(60/state.tempo)*div),type:'off',midi:n.midi}); });
  events.sort((a,b)=>a.t-b.t||(a.type==='off'?-1:1));
  const bytes=[]; const push=(...b)=>bytes.push(...b);
  const varLen=v=>{ const out=[]; do{ out.unshift(v&0x7f); v>>=7; }while(v); out.forEach((b,i)=>push(i<out.length-1?b|0x80:b)); };
  push(0x4D,0x54,0x68,0x64,0,0,0,6,0,0,0,1,0,div>>8,div&0xFF);
  const track=[]; const tp=(...b)=>track.push(...b);
  const tv=v=>{ const out=[]; do{ out.unshift(v&0x7f); v>>=7; }while(v); out.forEach((b,i)=>tp(i<out.length-1?b|0x80:b)); };
  tv(0); tp(0xFF,0x51,0x03,tempoUs>>16,(tempoUs>>8)&0xFF,tempoUs&0xFF);
  let last=0;
  events.forEach(e=>{ tv(e.t-last); last=e.t; tp(e.type==='on'?0x90:0x80,e.midi,e.type==='on'?e.vel:0); });
  tv(0); tp(0xFF,0x2F,0x00);
  push(0x4D,0x54,0x72,0x6B,(track.length>>>24)&0xFF,(track.length>>>16)&0xFF,(track.length>>>8)&0xFF,track.length&0xFF,...track);
  downloadBlob(new Blob([new Uint8Array(bytes)],{type:'audio/midi'}), state.title+'.mid');
  toast('MIDI diunduh');
}
function exportMusicXml(){
  let xml=`<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1">`;
  state.notes.slice(0,200).forEach(n=>{ xml+=`<note><pitch><step>${NOTE_NAMES[n.midi%12][0]}</step><octave>${Math.floor(n.midi/12)-1}</octave></pitch><duration>${Math.round(n.dur*4)}</duration><type>quarter</type></note>`; });
  xml+=`</measure></part></score-partwise>`;
  downloadBlob(new Blob([xml],{type:'application/xml'}), state.title+'.musicxml'); toast('MusicXML diunduh');
}

/* ---------- Edit mode: klik piano roll ---------- */
$('#rollCanvas').addEventListener('pointerdown',e=>{
  if(!state.editMode) return;
  const rect=e.target.getBoundingClientRect();
  const x=e.clientX-rect.left, y=e.clientY-rect.top;
  const t=x/PX_PER_SEC, midi=Math.round(MAX_MIDI-(y-ROLL_TOP)/ROW_H);
  if(midi<MIN_MIDI||midi>MAX_MIDI) return;
  const hit=visibleNotes().find(n=>Math.abs(n.start-t)<0.15&&n.midi===midi);
  if(hit){ state.selected=hit; }
  else{
    const n={midi,start:Math.round(t*4)/4,dur:60/state.tempo*0.9,hand:midi>=60?'R':'L',finger:midi>=60?3:5};
    state.notes.push(n); state.selected=n; sortNotes(); playNote(midi,0.4);
  }
  drawRoll(); drawSheet();
});
document.addEventListener('keydown',e=>{
  if((e.key==='Delete'||e.key==='Backspace')&&state.selected&&state.editMode){
    state.notes=state.notes.filter(n=>n!==state.selected); state.selected=null; drawRoll(); drawSheet(); toast('Not dihapus');
  }
  if(e.key===' '&&!/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)){ e.preventDefault(); play(); }
});

/* ---------- UI wiring ---------- */
function openModal(id){ $(id).classList.remove('hidden'); }
function closeModals(){ $$('.modal-backdrop').forEach(m=>m.classList.add('hidden')); }
$$('[data-close]').forEach(b=>b.addEventListener('click',closeModals));
$$('.modal-backdrop').forEach(m=>m.addEventListener('click',e=>{ if(e.target===m) closeModals(); }));

$('#newScoreBtn').addEventListener('click',()=>openModal('#createModal'));
$('#downloadBtn').addEventListener('click',()=>openModal('#downloadModal'));
$('#settingsBtn').addEventListener('click',()=>openModal('#settingsModal'));
$('#transposeBtn').addEventListener('click',()=>openModal('#transposeModal'));
$('#dlMidi').addEventListener('click',()=>{ exportMidi(); closeModals(); });
$('#dlPdf').addEventListener('click',()=>{ window.print(); });
$('#dlMusicXml').addEventListener('click',()=>{ exportMusicXml(); closeModals(); });
$('#dlJson').addEventListener('click',()=>{ downloadBlob(new Blob([JSON.stringify({title:state.title,notes:state.notes,chords:state.chords,tempo:state.tempo,key:state.key,duration:state.duration})],{type:'application/json'}), state.title+'.json'); closeModals(); });
$('#openJson').addEventListener('change',async e=>{ const f=e.target.files[0]; if(!f)return; const j=JSON.parse(await f.text()); state.title=j.title||'Proyek'; state.notes=j.notes||[]; state.chords=j.chords||[]; state.tempo=j.tempo||120; state.key=j.key||'D'; state.duration=j.duration||30; $('#songTitle').value=state.title; sortNotes(); refreshAll(); closeModals(); toast('Proyek dibuka'); });
$('#audioFile').addEventListener('change',e=>{ if(e.target.files[0]){ handleAudioFile(e.target.files[0]); closeModals(); } });
$('#demoBtn').addEventListener('click',()=>{ loadDemo(); closeModals(); });
$('#blankBtn').addEventListener('click',()=>{ state.notes=[]; state.chords=[]; state.duration=16; state.title='Partitur baru'; $('#songTitle').value=state.title; setMode(true); refreshAll(); closeModals(); toast('Mode Edit aktif — klik piano roll untuk menambah not'); });
$('#micBtn').addEventListener('click',async()=>{
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    toast('Merekam… mainkan piano/nyanyikan (maks 15 detik)');
    const rec=new MediaRecorder(stream); const chunks=[];
    rec.ondataavailable=e=>chunks.push(e.data);
    rec.onstop=async()=>{ stream.getTracks().forEach(t=>t.stop()); const blob=new Blob(chunks); const file=new File([blob],'rekaman.webm'); await handleAudioFile(file); closeModals(); };
    rec.start(); setTimeout(()=>rec.stop(),15000);
  }catch(e){ toast('Mikrofon tidak tersedia / izin ditolak'); }
});
$('#ytBtn').addEventListener('click',()=>{
  const url=$('#ytInput').value.trim();
  if(!url) return toast('Tempel tautan dulu');
  showProgress(true,0.3,'Mengambil audio dari tautan…');
  setTimeout(()=>{ showProgress(true,0.7,'Menganalisis…'); setTimeout(()=>{ loadDemo(); showProgress(false); closeModals(); toast('Tautan diproses (demo) — unggah file audio untuk hasil asli'); },900); },900);
});
['dragover','drop'].forEach(ev=>document.addEventListener(ev,e=>{ e.preventDefault(); if(ev==='drop'&&e.dataTransfer.files[0]) handleAudioFile(e.dataTransfer.files[0]); }));

$('#playBtn').addEventListener('click',play);
$('#prevBtn').addEventListener('click',()=>{ pause(); state.playOffset=0; updateTime(); $('#playheadRoll').style.left='0px'; });
$('#speedBtn').addEventListener('click',()=>{ const speeds=[0.5,0.75,1,1.25,1.5,2]; state.speed=speeds[(speeds.indexOf(state.speed)+1)%speeds.length]; $('#speedBtn').textContent=state.speed+'×'; if(state.playing){ pause(); play(); } });
$('#tempoChip').addEventListener('click',()=>openModal('#settingsModal'));
$('#tempoInput').addEventListener('change',e=>{ state.tempo=Math.min(240,Math.max(40,+e.target.value||120)); refreshAll(); });
$('#volRange').addEventListener('input',e=>{ state.volume=e.target.value/100; if(masterGain) masterGain.gain.value=state.volume; });
$('#rhColor').addEventListener('input',e=>{ state.rhColor=e.target.value; drawRoll(); });
$('#lhColor').addEventListener('input',e=>{ state.lhColor=e.target.value; drawRoll(); });
$('#fingerToggle').addEventListener('change',e=>{ state.fingers=e.target.checked; drawRoll(); drawSheet(); });
$('#sustainToggle').addEventListener('change',e=>{ state.sustain=e.target.checked; });

function setMode(edit){ state.editMode=edit; $('#readMode').classList.toggle('active',!edit); $('#editMode').classList.toggle('active',edit); toast(edit?'Mode Edit: klik piano roll untuk menambah not, Delete untuk menghapus':'Mode Baca'); }
$('#readMode').addEventListener('click',()=>setMode(false));
$('#editMode').addEventListener('click',()=>setMode(true));
$('#scoreSrcBtn').addEventListener('click',()=>{ state.source='score'; $('#scoreSrcBtn').classList.add('active'); $('#origSrcBtn').classList.remove('active'); });
$('#origSrcBtn').addEventListener('click',()=>{ if(!state.audioURL) return toast('Belum ada audio asli — unggah file dulu'); state.source='orig'; $('#origSrcBtn').classList.add('active'); $('#scoreSrcBtn').classList.remove('active'); });
$('#fromScoreBtn').addEventListener('click',()=>{ $('#fromScoreBtn').classList.add('active'); $('#fromRecBtn').classList.remove('active'); });
$('#fromRecBtn').addEventListener('click',()=>{ $('#fromRecBtn').classList.add('active'); $('#fromScoreBtn').classList.remove('active'); if(!state.audioURL) toast('Belum ada rekaman — unggah audio dulu'); });
$('#handFilter').addEventListener('click',()=>{ const order=['both','R','L']; state.handFilter=order[(order.indexOf(state.handFilter)+1)%3]; $('#handFilter').textContent= state.handFilter==='both'?'● Tangan ▾': state.handFilter==='R'?'● Tangan kanan ▾':'● Tangan kiri ▾'; drawRoll(); drawSheet(); });
$('#expandBtn').addEventListener('click',()=>{ const w=$('#rollWrap'); w.style.flex = w.style.flex==='2'?'1':'2'; setTimeout(drawRoll,50); });
$('#difficultySel').addEventListener('change',e=>{ state.difficulty=e.target.value; drawRoll(); drawSheet(); toast('Tingkat kesulitan: '+e.target.selectedOptions[0].text); });
$('#metronomeBtn').addEventListener('click',()=>{ state.metronome=!state.metronome; $('#metroState').textContent=state.metronome?'Nyala':'Mati'; if(state.playing){ if(state.metroTimer)clearInterval(state.metroTimer); if(state.metronome)startMetronome(); } });
$('#loopBtn').addEventListener('click',()=>{ state.loop=!state.loop; $('#loopState').textContent=state.loop?'Nyala':'Mati'; });
$('#retranscribeBtn').addEventListener('click',()=>openModal('#createModal'));
$('#shareBtn').addEventListener('click',async()=>{ const url=location.href.split('#')[0]+'#'+encodeURIComponent(state.title); try{ await navigator.clipboard.writeText(url); toast('Tautan disalin: '+url); }catch(e){ toast(url); } });
$('#lyricsBtn').addEventListener('click',()=>{ const t=prompt('Tulis lirik (akan tampil di bawah paranada):',state.lyrics); if(t!==null){ state.lyrics=t; const el=$('#lyricsLine'); el.textContent=t; el.classList.toggle('hidden',!t); } });
$('#reportBtn').addEventListener('click',()=>toast('Terima kasih! Laporan dikirim (demo).'));
$('#proBtn').addEventListener('click',()=>toast('Transkripsi profesional GRATIS di FyyTruetune ✦'));
$('#tourBtn').addEventListener('click',()=>toast('Tur: ▶ putar • Edit = ubah not • ⬇ unduh MIDI/PDF • Annie = tanya AI'));
$('#feedbackBtn').addEventListener('click',()=>toast('Masukan kamu berharga! (demo)'));
$('#instrumentChip').addEventListener('click',()=>toast('Instrumen: Piano (semua gratis)'));
$('#tunerBtn').addEventListener('click',()=>{ playNote(69,1); toast('A4 = 440 Hz'); });
$('#keyChip').addEventListener('click',()=>openModal('#transposeModal'));
$('#songTitle').addEventListener('change',e=>{ state.title=e.target.value||'Tanpa judul'; addProject(); });
$('#collapseBtn').addEventListener('click',()=>$('#toolPanel').classList.toggle('open'));
$('#backBtn').addEventListener('click',()=>$('#toolPanel').classList.remove('open'));

/* Transposisi */
$$('#transposeModal [data-shift]').forEach(b=>b.addEventListener('click',()=>{
  const sh=+b.dataset.shift;
  state.notes.forEach(n=>{ n.midi=Math.min(108,Math.max(0,n.midi+sh)); });
  state.keyRoot=(state.keyRoot+sh+12)%12;
  state.key=Object.keys(KEY_ROOTS).find(k=>KEY_ROOTS[k]===state.keyRoot)||'C';
  refreshAll(); closeModals(); toast('Ditransposisi '+(sh>0?'+':'')+sh+' — kunci sekarang '+state.key);
}));

/* Rating */
$$('#stars button').forEach(b=>b.addEventListener('click',()=>{
  const v=+b.dataset.v;
  $$('#stars button').forEach(x=>x.classList.toggle('on',+x.dataset.v<=v));
  $('#ratingMsg').textContent=['','😞 Maaf, kami perbaiki!','🙂 Lumayan!','😊 Bagus!','😄 Hebat!','🤩 Luar biasa!'][v];
}));

/* Proyek / recent */
function renderRecent(){
  const el=$('#recentList'); el.innerHTML='';
  state.projects.slice(0,5).forEach((p,i)=>{
    const b=document.createElement('button'); b.className='recent-item'+(i===0?' active':'');
    b.innerHTML=`<span class="ri-icon">♫</span> ${p.title}`;
    b.addEventListener('click',()=>{ state.title=p.title; $('#songTitle').value=p.title; state.notes=p.notes||[]; state.chords=p.chords||[]; state.tempo=p.tempo||120; state.key=p.key||'D'; state.duration=p.duration||30; sortNotes(); refreshAll(); });
    el.appendChild(b);
  });
}
$('#seeAllBtn').addEventListener('click',()=>toast(state.projects.length+' proyek tersimpan di browser ini'));
$$('.nav-item[data-view]').forEach(b=>b.addEventListener('click',()=>{ $$('.nav-item[data-view]').forEach(x=>x.classList.remove('active')); b.classList.add('active'); if(b.dataset.view==='search'){ const q=prompt('Cari proyek:'); if(q){ const p=state.projects.find(x=>x.title.toLowerCase().includes(q.toLowerCase())); if(p) toast('Ditemukan: '+p.title); else toast('Tidak ditemukan'); } } else toast(state.projects.length+' proyek'); }));

/* Annie AI (asisten lokal) */
$('#annieBtn').addEventListener('click',()=>$('#anniePanel').classList.toggle('hidden'));
$('#annieClose').addEventListener('click',()=>$('#anniePanel').classList.add('hidden'));
function annieReply(q){
  q=q.toLowerCase();
  if(q.includes('sederhan')||q.includes('mudah')||q.includes('pemula')){ state.difficulty='easy'; $('#difficultySel').value='easy'; drawRoll(); drawSheet(); return 'Siap! Aku sederhanakan partiturnya ke tingkat Pemula — not pendek disembunyikan. Coba tekan ▶.'; }
  if(q.includes('transpos')||q.includes('kunci')||q.includes('nada dasar')) return 'Kunci saat ini '+state.key+'. Gunakan tombol Transposisi di panel kiri untuk naik/turun setengah nada.';
  if(q.includes('akor')||q.includes('progresi')) return 'Progresi akornya: '+state.chords.map(c=>c.name).join(' – ')+'. Ini pola pop yang sangat umum!';
  if(q.includes('tempo')||q.includes('cepat')||q.includes('lambat')) return 'Tempo saat ini '+state.tempo+' BPM. Ubah di Pengaturan (⚙) atau tombol kecepatan 1× di atas.';
  if(q.includes('unduh')||q.includes('midi')||q.includes('pdf')) return 'Klik tombol ⬇ di kanan atas untuk unduh MIDI, PDF, atau MusicXML — semuanya gratis.';
  if(q.includes('halo')||q.includes('hai')) return 'Halo! Ada yang bisa kubantu soal partitur ini?';
  return 'Hmm, aku masih belajar. Coba tanya: "sederhanakan", "jelaskan progresi akornya", atau "cara unduh MIDI".';
}
$('#annieSend').addEventListener('click',sendAnnie);
$('#annieInput').addEventListener('keydown',e=>{ if(e.key==='Enter') sendAnnie(); });
function sendAnnie(){
  const inp=$('#annieInput'), q=inp.value.trim(); if(!q) return;
  const box=$('#annieMsgs');
  box.insertAdjacentHTML('beforeend',`<div class="msg user">${q}</div>`);
  inp.value=''; box.scrollTop=box.scrollHeight;
  setTimeout(()=>{ box.insertAdjacentHTML('beforeend',`<div class="msg ai">${annieReply(q)}</div>`); box.scrollTop=box.scrollHeight; },500);
}

/* Init */
buildKeyboard();
loadDemo();
window.addEventListener('resize',()=>{ drawRoll(); });
