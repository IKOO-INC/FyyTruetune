'use strict';
/* ============================================================
   FyyTruetune — transkripsi audio -> partitur + piano roll + MIDI
   100% gratis, berjalan di browser (Web Audio API).
   ============================================================ */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const MUSIC = window.FyyMusic;
if(!MUSIC) throw new Error('FyyTruetune Music Engine gagal dimuat.');

/* ---------- State ---------- */
const NOTE_NAMES = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
const KEY_ROOTS = {C:0,'C#':1,Db:1,D:2,'D#':3,Eb:3,E:4,F:5,'F#':6,Gb:6,G:7,'G#':8,Ab:8,A:9,'A#':10,Bb:10,B:11};
const state = {
  title: 'audio [music]',
  notes: [],            // {midi, start(sec), dur(sec), hand:'L'|'R', finger}
  chords: [],           // {name, time}
  tempo: 120, key: 'D', keyRoot: 2, keyMode: 'major',
  duration: 30, playing: false, playStartCtx: 0, playOffset: 0,
  vocalMode: 'vocal',
  speed: 1, volume: 0.8, editMode: false, source: 'score',
  handFilter: 'both', difficulty: 'hard', lyrics: '',
  audioBuffer: null, audioURL: null, metronome: false, loop: false,
  rhColor: '#4da3ff', lhColor: '#2ee6a8', fingers: true, sustain: true,
  selected: null, projects: JSON.parse(localStorage.getItem('fyy_projects') || '[]'),
};
let actx = null, masterGain = null, scheduled = [], rafId = null, metroTimer = null, playIndex = 0, rollFrame = null, noteEndPrefix = [];
const PX_PER_SEC = 46, ROLL_TOP = 36, ROW_H = 15, MIN_MIDI = 21, MAX_MIDI = 108;
const SCHEDULE_AHEAD_SECONDS = 2.5;

function ctx(){ if(!actx){ actx = new (window.AudioContext||window.webkitAudioContext)(); masterGain = actx.createGain(); masterGain.gain.value = state.volume; masterGain.connect(actx.destination);} if(actx.state==='suspended') actx.resume(); return actx; }
function toast(msg){ const t=$('#toast'); t.textContent=msg; t.classList.remove('hidden'); clearTimeout(t._h); t._h=setTimeout(()=>t.classList.add('hidden'),2600); }
function fmtTime(s){ s=Math.max(0,Math.floor(s)); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
function midiName(m){ return NOTE_NAMES[((m%12)+12)%12] + (Math.floor(m/12)-1); }
function saveProjects(){
  try{ localStorage.setItem('fyy_projects', JSON.stringify(state.projects.slice(0,20))); }
  catch(e){
    try{ state.projects=state.projects.slice(0,3); localStorage.setItem('fyy_projects',JSON.stringify(state.projects)); toast('Penyimpanan penuh; hanya proyek terbaru yang disimpan.'); }
    catch(err){ toast('Proyek tetap terbuka, tetapi browser tidak dapat menyimpannya.'); }
  }
  renderRecent();
}
function addProject(){ const p={title:state.title, notes:state.notes, chords:state.chords, tempo:state.tempo, key:state.key, keyMode:state.keyMode, duration:state.duration, ts:Date.now()}; state.projects = [p, ...state.projects.filter(x=>x.title!==p.title)]; saveProjects(); }

/* ---------- Lagu contoh (D–G–A–D–Bm, mirip referensi) ---------- */
function loadDemo(){
  if(state.audioURL) URL.revokeObjectURL(state.audioURL);
  state.audioURL=null; state.audioBuffer=null; $('#origAudio').removeAttribute('src');
  state.title='audio [music]'; $('#songTitle').value=state.title;
  state.tempo=120; state.key='D'; state.keyRoot=2; state.keyMode='major'; state.duration=30; state.lyrics='';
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
function sortNotes(){
  state.notes.sort((a,b)=>a.start-b.start||a.midi-b.midi);
  let maxEnd=0;noteEndPrefix=[];
  for(const note of state.notes){maxEnd=Math.max(maxEnd,note.start+note.dur);noteEndPrefix.push(maxEnd);}
}

/* ---------- Render: Piano Roll ---------- */
function visibleNotes(){
  let n = state.notes;
  if(state.handFilter==='L') n=n.filter(x=>x.hand==='L');
  if(state.handFilter==='R') n=n.filter(x=>x.hand==='R');
  if(state.difficulty==='easy') n=n.filter(x=>x.dur>=0.35);
  if(state.difficulty==='medium') n=n.filter(x=>x.dur>=0.18);
  return n;
}
function scheduleRollDraw(){
  if(rollFrame!==null)return;
  rollFrame=requestAnimationFrame(()=>{rollFrame=null;drawRoll();});
}
function drawRoll(){
  const cv=$('#rollCanvas'), inner=$('#rollInner'), scroll=$('#rollScroll');
  const contentW=Math.max(scroll.clientWidth||900,state.duration*PX_PER_SEC+80);
  const viewW=Math.max(1,Math.min(contentW,scroll.clientWidth||900));
  const scrollLeft=Math.max(0,Math.min(scroll.scrollLeft,contentW-viewW));
  const H=(MAX_MIDI-MIN_MIDI+1)*ROW_H+ROLL_TOP;
  const startSec=scrollLeft/PX_PER_SEC, endSec=(scrollLeft+viewW)/PX_PER_SEC;
  cv.width=viewW; cv.height=H; cv.style.width=viewW+'px'; cv.style.height=H+'px';
  cv.style.position='absolute'; cv.style.left=scrollLeft+'px'; cv.style.top='0';
  inner.style.position='relative'; inner.style.width=contentW+'px'; inner.style.height=H+'px';
  const g=cv.getContext('2d');
  g.fillStyle='#0b0b0b'; g.fillRect(0,0,viewW,H);
  // Render only grid lines inside the visible window; keep the full song scrollable.
  const beat=60/state.tempo;
  for(let t=Math.floor(startSec/beat)*beat;t<=endSec+beat;t+=beat){
    const x=t*PX_PER_SEC-scrollLeft;
    g.strokeStyle=Math.abs(t%(beat*4))<0.01?'#2c2c2c':'#1a1a1a';
    g.beginPath();g.moveTo(x,ROLL_TOP);g.lineTo(x,H);g.stroke();
  }
  for(let midi=MIN_MIDI;midi<=MAX_MIDI;midi++){
    const y=ROLL_TOP+(MAX_MIDI-midi)*ROW_H;
    const black=[1,3,6,8,10].includes(midi%12);
    g.fillStyle=black?'#101010':'#131313';g.fillRect(0,y,viewW,ROW_H);
    g.strokeStyle='#1e1e1e';g.beginPath();g.moveTo(0,y);g.lineTo(viewW,y);g.stroke();
    if(midi%12===0){g.fillStyle='#666';g.font='9px sans-serif';g.fillText('C'+(midi/12-1),4,y+11);}
  }
  const notes=visibleNotes();
  // Binary-search the visible time range; avoid painting thousands of off-screen notes.
  let lo=0,hi=notes.length;
  const earliest=Math.max(0,startSec-30); // allow long sustained notes to enter the viewport
  while(lo<hi){const mid=(lo+hi)>>1;if(notes[mid].start<earliest)lo=mid+1;else hi=mid;}
  for(let i=lo;i<notes.length&&notes[i].start<=endSec;i++){
    const n=notes[i];if(n.start+n.dur<startSec)continue;
    const x=n.start*PX_PER_SEC-scrollLeft,y=ROLL_TOP+(MAX_MIDI-n.midi)*ROW_H+1.5,w=Math.max(6,n.dur*PX_PER_SEC-1.5);
    g.fillStyle=n.hand==='R'?state.rhColor:state.lhColor;
    g.globalAlpha=.92;roundRect(g,x,y,w,ROW_H-3,3);g.fill();g.globalAlpha=1;
    if(state.fingers&&n.finger){g.fillStyle='#0a0a0a';g.font='bold 9px sans-serif';g.fillText(n.finger,x+3,y+10);}
    if(state.selected===n){g.strokeStyle='#fff';g.lineWidth=2;roundRect(g,x,y,w,ROW_H-3,3);g.stroke();}
  }
  const cl=$('#chordLabels');cl.innerHTML='';
  state.chords.forEach(c=>{
    const at=c.start!==undefined?c.start:c.time;
    if(at<startSec-1||at>endSec+1)return;
    const d=document.createElement('div');d.className='chord-tag';d.textContent=c.name;
    d.style.left=(at*PX_PER_SEC)+'px';d.style.top='8px';cl.appendChild(d);
  });
  const playT=state.playing?currentTime():state.playOffset;
  $('#playheadRoll').style.left=(playT*PX_PER_SEC-scrollLeft)+'px';
}
function roundRect(g,x,y,w,h,r){ g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); }

/* ---------- Render: Partitur panjang (grand staff SVG, semua birama) ---------- */
const SHEET_METRICS={width:1200,x0:78,x1:1174,barsPerSystem:4,systemHeight:154};
function diatonicPitch(midi){
  const pc=((midi%12)+12)%12, octave=Math.floor(midi/12)-1;
  const map=[['C',0],['C',0],['D',1],['D',1],['E',2],['F',3],['F',3],['G',4],['G',4],['A',5],['A',5],['B',6]][pc];
  return {letter:map[0],step:octave*7+map[1],accidental:([1,3,6,8,10].includes(pc)?'♯':'')};
}
function staffNoteY(midi,hand,systemTop){
  const p=diatonicPitch(midi);
  const bottom=hand==='R'?systemTop+70:systemTop+126;
  const reference=hand==='R'?30:18; // treble E4 / bass G2
  return {y:bottom-(p.step-reference)*4.5,accidental:p.accidental};
}
function drawSheet(){
  const svg=$('#sheetSvg');
  const W=SHEET_METRICS.width, x0=SHEET_METRICS.x0, x1=SHEET_METRICS.x1;
  const beat=60/state.tempo, barDur=beat*4;
  const bars=Math.max(1,Math.ceil(state.duration/barDur));
  const perSystem=SHEET_METRICS.barsPerSystem;
  const systems=Math.ceil(bars/perSystem);
  const systemH=SHEET_METRICS.systemHeight;
  const H=Math.max(systemH,systems*systemH+12);
  const bw=(x1-x0)/perSystem;
  let s=`<rect width="${W}" height="${H}" fill="#f4f1ea"/>`;
  const notes=visibleNotes();
  for(let sys=0;sys<systems;sys++){
    const top=sys*systemH, trebleTop=top+34, bassTop=top+90;
    const trebleBottom=trebleTop+36, bassBottom=bassTop+36;
    const firstBar=sys*perSystem;
    s+=`<text x="${x0}" y="${top+17}" font-size="12" font-weight="600" fill="#333">♩ = ${state.tempo} · ${state.key}${state.keyMode==='minor'?' minor':' major'}</text>`;
    for(const [staffTop,staffBottom,clef] of [[trebleTop,trebleBottom,'𝄞'],[bassTop,bassBottom,'𝄢']]){
      for(let line=0;line<5;line++){
        const y=staffTop+line*9;
        s+=`<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="#272727" stroke-width="1"/>`;
      }
      s+=`<text x="${x0-37}" y="${staffBottom-2}" font-size="42" fill="#111">${clef}</text>`;
    }
    for(let local=0;local<=perSystem;local++){
      const barIndex=firstBar+local;
      if(barIndex>bars) continue;
      const x=x0+local*bw;
      const last=(local===perSystem || barIndex===bars);
      s+=`<line x1="${x}" y1="${trebleTop}" x2="${x}" y2="${bassBottom}" stroke="#333" stroke-width="${last?'1.8':'1'}"/>`;
      if(!last){
        s+=`<text x="${x+4}" y="${top+29}" font-size="10" fill="#555">${barIndex+1}</text>`;
      }
    }
    for(let bar=firstBar;bar<Math.min(firstBar+perSystem,bars);bar++){
      const barX=x0+(bar-firstBar)*bw;
      const chord=state.chords.find(c=>Math.floor((c.start??c.time??0)/barDur)===bar);
      if(chord) s+=`<text x="${barX+9}" y="${trebleTop-5}" font-size="14" font-weight="700" fill="#111">${chord.name}</text>`;
    }
    notes.forEach(n=>{
      const bar=Math.floor(n.start/barDur);
      if(bar<firstBar||bar>=firstBar+perSystem) return;
      const hand=n.hand==='L'?'L':'R';
      const inBar=((n.start%barDur)+barDur)%barDur;
      const x=x0+(bar-firstBar)*bw+(inBar/barDur)*bw+7;
      const p=staffNoteY(n.midi,hand,top);
      const y=p.y;
      // Ledger line for notes outside each staff.
      const staffTop=hand==='R'?trebleTop:bassTop;
      const staffBottom=hand==='R'?trebleBottom:bassBottom;
      for(let ly=staffBottom+9;ly<=y+1;ly+=9) s+=`<line x1="${x-9}" y1="${ly}" x2="${x+9}" y2="${ly}" stroke="#222" stroke-width="1"/>`;
      for(let ly=staffTop-9;ly>=y-1;ly-=9) s+=`<line x1="${x-9}" y1="${ly}" x2="${x+9}" y2="${ly}" stroke="#222" stroke-width="1"/>`;
      if(p.accidental) s+=`<text x="${x-12}" y="${y+4}" font-size="13" fill="#111">${p.accidental}</text>`;
      const stemUp=hand==='R';
      const stemX=x+(stemUp?5:-5), stemEnd=y+(stemUp?-27:27);
      s+=`<ellipse cx="${x}" cy="${y}" rx="5.8" ry="4.3" fill="#111" transform="rotate(-18 ${x} ${y})"/>`;
      s+=`<line x1="${stemX}" y1="${y}" x2="${stemX}" y2="${stemEnd}" stroke="#111" stroke-width="1.4"/>`;
      if(n.dur>beat*0.72){
        const flagEnd=stemX+(stemUp?10:-10);
        s+=`<path d="M ${stemX} ${stemEnd} q ${stemUp?12:-12} 3 ${stemUp?7:-7} 10" fill="none" stroke="#111" stroke-width="1.3"/>`;
      }
      if(state.fingers&&n.finger) s+=`<text x="${x-3}" y="${y+(stemUp?15:-9)}" font-size="8" fill="#0e9f7a" font-weight="700">${n.finger}</text>`;
    });
  }
  svg.setAttribute('viewBox',`0 0 ${W} ${H}`);
  svg.setAttribute('height',H);
  svg.setAttribute('width',W);
  svg.innerHTML=s;
  $('#sheetPage').style.height=H+'px';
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
function playNote(midi, dur=0.4, when=0, vel=0.5, releaseOverride=null){
  const c=ctx(),t=c.currentTime+when;
  const f=440*Math.pow(2,(midi-69)/12);
  const o=c.createOscillator(),o2=c.createOscillator(),g=c.createGain();
  o.type='triangle';o.frequency.value=f;o2.type='sine';o2.frequency.value=f*2;
  const g2=c.createGain();g2.gain.value=0.22;
  const release=releaseOverride??(state.sustain?0.42:0.12);
  const audibleEnd=t+Math.max(0.06,dur),stopAt=audibleEnd+release;
  g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(vel,t+0.012);
  g.gain.exponentialRampToValueAtTime(0.001,stopAt);
  o.connect(g);o2.connect(g2);g2.connect(g);g.connect(masterGain);
  o.start(t);o2.start(t);o.stop(stopAt+0.025);o2.stop(stopAt+0.025);
  return {osc:o,osc2:o2,gain:g,stop:stopAt+0.025};
}

/* ---------- Playback ---------- */
function currentTime(){ return state.playing ? state.playOffset + (ctx().currentTime-state.playStartCtx)*state.speed : state.playOffset; }
function findPlayIndex(from){
  let startLo=0,startHi=state.notes.length;
  while(startLo<startHi){const mid=(startLo+startHi)>>1;if(state.notes[mid].start<from)startLo=mid+1;else startHi=mid;}
  // Prefix maximum lets a seek include any long note that is still sustaining,
  // without scanning every note or incorrectly assuming note ends are sorted.
  let endLo=0,endHi=noteEndPrefix.length;
  while(endLo<endHi){const mid=(endLo+endHi)>>1;if(noteEndPrefix[mid]<=from)endLo=mid+1;else endHi=mid;}
  return Math.min(startLo,endLo);
}
function scheduleUpcoming(now){
  if(state.source!=='score')return;
  const until=now+SCHEDULE_AHEAD_SECONDS*state.speed;
  while(playIndex<state.notes.length&&state.notes[playIndex].start<=until){
    const note=state.notes[playIndex++],end=note.start+note.dur;
    if(end<=now)continue;
    const started=Math.max(now,note.start);
    const delay=Math.max(0,(note.start-now)/state.speed);
    const duration=Math.max(0.045,(end-started)/state.speed);
    const velocity=Math.max(0.12,Math.min(0.75,(note.amp||0.5)*0.72));
    const voice=playNote(note.midi,duration,delay,velocity);
    scheduled.push({...voice,midi:note.midi,start:note.start,end});
  }
}
function play(){
  if(state.playing)return pause();
  ctx();
  state.playing=true;state.playStartCtx=actx.currentTime;
  $('#playBtn').textContent='⏸';
  const from=state.playOffset;
  scheduled=[];playIndex=findPlayIndex(from);
  if(state.source==='orig'&&state.audioURL){
    const audio=$('#origAudio');audio.currentTime=from;audio.playbackRate=state.speed;audio.play().catch(()=>{});
  }else scheduleUpcoming(from);
  if(state.metronome)startMetronome();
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
  state.metroTimer=setInterval(()=>{ playNote(b%4===0?88:76,0.045,0,0.22,0.035); b++; }, beat*1000);
}
function updateSheetPlayhead(t){
  const p=$('#playheadSheet'), scroll=$('#sheetScroll');
  const {x0,x1,barsPerSystem,systemHeight}=SHEET_METRICS;
  const barDur=240/state.tempo, bar=Math.max(0,Math.floor(t/barDur));
  const within=((t%barDur)+barDur)%barDur;
  const bw=(x1-x0)/barsPerSystem;
  const x=x0+(bar%barsPerSystem+within/barDur)*bw;
  const y=Math.floor(bar/barsPerSystem)*systemHeight+34;
  p.style.left=(x-scroll.scrollLeft)+'px';
  p.style.top=(y-scroll.scrollTop)+'px';
  p.style.height='92px';
}
function tick(){
  if(!state.playing)return;
  const t=currentTime();
  if(t>=state.duration){
    if(state.loop){pause();state.playOffset=0;play();}
    else{pause();state.playOffset=0;updateTime();updateSheetPlayhead(0);drawRoll();}
    return;
  }
  scheduleUpcoming(t);
  scheduled=scheduled.filter(s=>s.end>=t-0.04);
  updateTime();
  const active=new Set(state.source==='score'?scheduled.filter(s=>t>=s.start&&t<=s.end).map(s=>s.midi):[]);
  highlightKeys(active);
  const scrollLeft=$('#rollScroll').scrollLeft;
  $('#playheadRoll').style.left=(t*PX_PER_SEC-scrollLeft)+'px';
  updateSheetPlayhead(t);
  rafId=requestAnimationFrame(tick);
}
function updateTime(){ $('#timeLabel').textContent=fmtTime(currentTime())+' / '+fmtTime(state.duration); }
function refreshAll(){ drawRoll(); drawSheet(); updateTime(); $('#playheadRoll').style.left=(state.playOffset*PX_PER_SEC-$('#rollScroll').scrollLeft)+'px'; updateSheetPlayhead(state.playOffset); $('#tempoVal').textContent=state.tempo; $('#keyVal').textContent=state.key+(state.keyMode==='minor'?'m':''); $('#tempoInput').value=state.tempo; $('#transposeInfo').textContent='Kunci saat ini: '+state.key+(state.keyMode==='minor'?' minor':' major'); }

/* ---------- Siapkan audio untuk AI ---------- */
function makeModelSamples(buffer, mode){
  const channels=buffer.numberOfChannels, length=buffer.length;
  const channelData=Array.from({length:channels},(_,c)=>buffer.getChannelData(c));
  const first=channelData[0], second=channels>1?channelData[1]:null;
  const mono=new Float32Array(length);
  let mixEnergy=0, sideEnergy=0, usedSide=false;
  for(let i=0;i<length;i++){
    let mixed=0;
    if(mode==='instrument'&&second){
      const side=first[i]-second[i];
      const mid=(first[i]+second[i])*0.5;
      mono[i]=side*0.5;
      sideEnergy+=side*side;
      mixEnergy+=mid*mid;
      usedSide=true;
    }else{
      for(let c=0;c<channels;c++) mixed+=channelData[c][i];
      mono[i]=mixed/channels;
    }
  }
  let fallback=false;
  if(usedSide){
    const sideRms=Math.sqrt(sideEnergy/length), midRms=Math.sqrt(mixEnergy/length);
    if(sideRms<Math.max(0.0001,midRms*0.06)){
      // Mono-compatible/center-heavy mix: cancellation would remove almost all music.
      for(let i=0;i<length;i++) mono[i]=(first[i]+second[i])*0.5;
      fallback=true;
    }
  }
  const targetLength=Math.max(1,Math.round(buffer.duration*22050));
  const samples=new Float32Array(targetLength);
  const ratio=buffer.sampleRate/22050;
  let peak=0;
  for(let i=0;i<targetLength;i++){
    const pos=i*ratio, left=Math.floor(pos), frac=pos-left;
    const a=mono[Math.min(left,length-1)]||0;
    const b=mono[Math.min(left+1,length-1)]||0;
    const value=a+(b-a)*frac;
    samples[i]=value;
    peak=Math.max(peak,Math.abs(value));
  }
  if(peak>0.00001){
    const gain=Math.min(8,0.92/peak);
    for(let i=0;i<samples.length;i++) samples[i]*=gain;
  }
  return {samples,monoUnavailable:mode==='instrument'&&!second,centerFallback:fallback};
}

async function handleAudioFile(file){
  if(!file) return;
  if(state.playing) pause();
  state.playOffset=0;
  showProgress(true,0.02,'Membuka file…',0);
  try{
    const ab=await file.arrayBuffer();
    let duration=0, musicReport=null;
    if(/\.(mid|midi)$/i.test(file.name)){
      const parsed=parseMidi(ab);
      const analysis=MUSIC.analyze(parsed.notes,parsed.duration,parsed.tempo);
      musicReport=analysis;
      state.notes=analysis.notes;
      state.duration=parsed.duration;
      state.tempo=parsed.tempo||analysis.tempo;
      state.key=analysis.key.key; state.keyRoot=analysis.key.root; state.keyMode=analysis.key.mode;
      state.chords=parsed.chords.length?parsed.chords:analysis.chords;
      state.audioBuffer=null;
      if(state.audioURL) URL.revokeObjectURL(state.audioURL);
      state.audioURL=null;
      $('#origAudio').removeAttribute('src');
      showProgress(true,0.95,'Menyiapkan partitur MIDI…',4);
    }else{
      showProgress(true,0.07,'Mendekode audio…',0);
      const audioContext=ctx();
      const buffer=await audioContext.decodeAudioData(ab.slice(0));
      duration=buffer.duration;
      state.audioBuffer=buffer;
      if(state.audioURL) URL.revokeObjectURL(state.audioURL);
      state.audioURL=URL.createObjectURL(file);
      $('#origAudio').src=state.audioURL;
      const prepared=makeModelSamples(buffer,state.vocalMode);
      if(prepared.monoUnavailable) toast('Audio mono: mode kurangi vokal tidak dapat memisahkan suara; AI tetap menganalisis audio penuh.');
      else if(prepared.centerFallback) toast('Mix hampir mono; pembatalan tengah dinonaktifkan agar musik tidak hilang.');
      showProgress(true,0.13,'Mencari pulsa ritme dan BPM dari audio…',1);
      const audioBeat=MUSIC.estimateAudioTempo(prepared.samples,22050);
      const tempoHint=audioBeat.confidence>=0.48&&Number.isFinite(audioBeat.tempo)?audioBeat:null;
      if(!window.FyyAI) throw new Error('AI belum termuat. Muat ulang halaman lalu coba lagi.');
      showProgress(true,0.16,'Memuat model AI Spotify…',1);
      const raw=await window.FyyAI.transcribe(prepared.samples,(p,status)=>{
        showProgress(true,0.16+p*0.58,status||`Transkripsi AI seluruh lagu… ${Math.round(p*100)}%`,1);
      });
      state.duration=duration;
      showProgress(true,0.78,'Logika musik Fyy: membersihkan dan merapikan not…',2);
      await new Promise(resolve=>setTimeout(resolve,0));
      const analysis=MUSIC.analyze(raw,duration,tempoHint);
      musicReport={...analysis,audioBeat};
      state.tempo=analysis.tempo;
      state.key=analysis.key.key; state.keyRoot=analysis.key.root; state.keyMode=analysis.key.mode;
      state.notes=analysis.notes;
      state.chords=analysis.chords;
      showProgress(true,0.95,`Logika musik selesai: ${analysis.stats.cleaned} not bersih, tempo ${analysis.tempo} BPM…`,4);
    }
    state.title=file.name.replace(/\.[^.]+$/,'')||'Audio baru';
    $('#songTitle').value=state.title;
    state.playOffset=0; state.source='score';
    $('#scoreSrcBtn').classList.add('active'); $('#origSrcBtn').classList.remove('active');
    sortNotes(); refreshAll(); addProject();
    showProgress(true,1,'Selesai — partitur mencakup '+fmtTime(state.duration)+' audio.',5);
    setTimeout(()=>{showProgress(false);closeModals();},900);
    const removed=musicReport?Math.max(0,musicReport.stats.input-musicReport.stats.cleaned):0;
    const audioTempoConfidence=musicReport?.audioBeat?.confidence;
    const rhythm=Number.isFinite(audioTempoConfidence)
      ?(audioTempoConfidence>=0.66?'BPM audio cukup stabil':'BPM otomatis perkiraan; cocokkan dengan lagu asli')
      :(musicReport?.beat?.confidence>=0.68?'tempo MIDI asli':'ritme perlu dicek');
    toast(`Selesai: ${state.notes.length.toLocaleString('id-ID')} not · ${fmtTime(state.duration)} · ${state.tempo} BPM · ${removed} deteksi lemah/duplikat disaring · ${rhythm}`);
  }catch(error){
    console.error('FyyTruetune transcription error:',error);
    showProgress(true,0,`Gagal: ${error.message||'format audio tidak didukung'}`,0);
    setTimeout(()=>showProgress(false),5000);
    toast(error.message||'Gagal memproses audio. Coba WAV atau MP3.');
  }
}
function showProgress(show,pct,txt,step=0){
  $('#progressWrap').classList.toggle('hidden',!show);
  if(!show) return;
  $('#progressFill').style.width=(Math.max(0,Math.min(1,pct))*100)+'%';
  $('#progressText').textContent=txt;
  $$('#aiSteps span').forEach((el,i)=>{
    el.classList.toggle('done',i<step);
    el.classList.toggle('current',i===Math.min(step,4));
  });
}

/* ---------- Parser MIDI sederhana ---------- */
function parseMidi(ab){
  const dv=new DataView(ab);
  if(dv.byteLength<14) throw new Error('Header MIDI tidak lengkap.');
  const headerLength=dv.getUint32(4),format=dv.getUint16(8),trackCount=dv.getUint16(10),rawDivision=dv.getUint16(12);
  if(headerLength<6||8+headerLength>dv.byteLength) throw new Error('Header MIDI tidak valid.');
  if(format>1||(rawDivision&0x8000)) throw new Error('Format MIDI atau pembagian waktu SMPTE belum didukung.');
  const division=rawDivision||480;
  let p=8+headerLength;
  const notes=[],tempoEvents=[];
  const readVar=end=>{
    let value=0,byte;
    do{
      if(p>=end) throw new Error('Data MIDI terpotong.');
      byte=dv.getUint8(p++);value=(value<<7)|(byte&0x7f);
    }while(byte&0x80);
    return value;
  };
  const active=new Map();let sequence=0;
  for(let track=0;track<trackCount;track++){
    if(p+8>dv.byteLength) throw new Error('Track MIDI terpotong.');
    const tag=String.fromCharCode(dv.getUint8(p),dv.getUint8(p+1),dv.getUint8(p+2),dv.getUint8(p+3));p+=4;
    if(tag!=='MTrk') throw new Error('Chunk track MIDI tidak valid.');
    const length=dv.getUint32(p);p+=4;
    if(p+length>dv.byteLength) throw new Error('Panjang track MIDI tidak valid.');
    const end=p+length;
    let tick=0,running=0,trackName='';
    while(p<end){
      tick+=readVar(end);
      let status=dv.getUint8(p);
      if(status<0x80){if(!running) throw new Error('Status MIDI berjalan tidak valid.');status=running;}
      else{p++;if(status<0xF0) running=status;}
      if(status===0xFF){
        if(p>=end) break;
        const type=dv.getUint8(p++),size=readVar(end);
        if(type===0x03&&size>0){
          let name='';for(let i=0;i<size&&p+i<end;i++) name+=String.fromCharCode(dv.getUint8(p+i));
          trackName=name;
        }
        if(type===0x51&&size>=3&&p+2<end){
          const microseconds=(dv.getUint8(p)<<16)|(dv.getUint8(p+1)<<8)|dv.getUint8(p+2);
          if(microseconds>0) tempoEvents.push({tick,microseconds,sequence:sequence++});
        }
        p=Math.min(end,p+size);
      }else if(status===0xF0||status===0xF7){
        p=Math.min(end,p+readVar(end));
      }else{
        const command=status&0xF0,channel=status&0x0F;
        const count=command===0xC0||command===0xD0?1:2;
        if(p+count>end) throw new Error('Event MIDI terpotong.');
        const midi=dv.getUint8(p++),velocity=count===2?dv.getUint8(p++):0;
        if(command===0x90&&velocity>0){
          const key=track+':'+channel+':'+midi,list=active.get(key)||[];
          const hand=trackName.includes('Left Hand')?'L':trackName.includes('Right Hand')?'R':null;
          list.push({tick,midi,channel,hand});active.set(key,list);
        }else if(command===0x80||(command===0x90&&velocity===0)){
          const key=track+':'+channel+':'+midi,list=active.get(key);
          if(list?.length){const onset=list.shift();notes.push({...onset,endTick:tick});if(!list.length)active.delete(key);}
        }
      }
    }
    if(p>end) throw new Error('Data track MIDI melebihi panjang chunk.');
    p=end;
  }
  tempoEvents.sort((a,b)=>a.tick-b.tick||a.sequence-b.sequence);
  let current={tick:0,seconds:0,microseconds:500000};
  const tempoMap=[current];
  for(const event of tempoEvents){
    if(event.tick<current.tick) continue;
    if(event.tick===current.tick){current={...current,microseconds:event.microseconds};tempoMap[tempoMap.length-1]=current;}
    else{
      current={tick:event.tick,seconds:current.seconds+(event.tick-current.tick)*current.microseconds/(division*1e6),microseconds:event.microseconds};
      tempoMap.push(current);
    }
  }
  const tickToSeconds=tick=>{
    let lo=0,hi=tempoMap.length;
    while(lo<hi){const mid=(lo+hi)>>1;if(tempoMap[mid].tick<=tick)lo=mid+1;else hi=mid;}
    const segment=tempoMap[Math.max(0,lo-1)];
    return segment.seconds+(tick-segment.tick)*segment.microseconds/(division*1e6);
  };
  const initialTempo=60000000/(tempoMap[0]?.microseconds||500000);
  const parsed=notes.map(note=>{
    const start=tickToSeconds(note.tick),end=tickToSeconds(note.endTick);
    const hand=note.hand|| (note.midi>=60?'R':'L');
    return {midi:note.midi,start,dur:Math.max(0.035,end-start),hand,finger:null};
  });
  const duration=parsed.length?Math.max(...parsed.map(n=>n.start+n.dur)):30;
  return {notes:parsed,chords:[],duration,tempo:initialTempo};
}

/* ---------- Export ---------- */
function downloadBlob(blob,name){ const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),2000); }
function exportMidi(){
  const div=480,tempoUs=Math.round(60000000/state.tempo),beat=60/state.tempo;
  const chunks=[];
  const makeTrack=(name,events)=>{
    const track=[],tp=(...values)=>track.push(...values);
    const tv=value=>{
      let v=Math.max(0,Math.floor(value));
      const out=[v&0x7f];
      while((v>>=7)>0) out.unshift((v&0x7f)|0x80);
      track.push(...out);
    };
    const nameBytes=Array.from(new TextEncoder().encode(name));
    tv(0);tp(0xFF,0x03);tv(nameBytes.length);track.push(...nameBytes);
    if(name==='Tempo'){
      tv(0);tp(0xFF,0x51,0x03,(tempoUs>>16)&0xFF,(tempoUs>>8)&0xFF,tempoUs&0xFF);
    }else{
      events.sort((a,b)=>a.t-b.t||(a.type==='off'?-1:1));
      let last=0;
      for(const event of events){
        tv(event.t-last);last=event.t;
        tp(event.type==='on'?0x90|event.channel:0x80|event.channel,event.midi,event.type==='on'?event.vel:0);
      }
    }
    tv(0);tp(0xFF,0x2F,0x00);
    chunks.push([0x4D,0x54,0x72,0x6B,(track.length>>>24)&0xFF,(track.length>>>16)&0xFF,(track.length>>>8)&0xFF,track.length&0xFF]);
    chunks.push(track);
  };
  const noteEvents=hand=>state.notes.filter(n=>hand==='R'?n.hand!=='L':n.hand==='L').flatMap(n=>{
    const start=Math.round(n.start/beat*div),end=Math.max(start+1,Math.round((n.start+n.dur)/beat*div));
    const channel=hand==='R'?0:1;
    return [
      {t:start,type:'on',midi:n.midi,vel:90,channel},
      {t:end,type:'off',midi:n.midi,vel:0,channel},
    ];
  });
  makeTrack('Tempo',[]);
  makeTrack('Melody - Right Hand',noteEvents('R'));
  makeTrack('Bass - Left Hand',noteEvents('L'));
  const bytes=[0x4D,0x54,0x68,0x64,0,0,0,6,0,1,0,3,div>>8,div&0xFF];
  for(const chunk of chunks) for(const byte of chunk) bytes.push(byte);
  downloadBlob(new Blob([new Uint8Array(bytes)],{type:'audio/midi'}),state.title+'.mid');
  toast('MIDI diunduh — bass dan melodi ada di track terpisah');
}
function xmlEscape(value){ return String(value).replace(/[&<>\"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&apos;'}[ch])); }
function keySignatureFifths(){
  const root=state.keyMode==='minor'?(state.keyRoot+3)%12:state.keyRoot;
  return ({0:0,7:1,2:2,9:3,4:4,11:5,6:6,1:7,5:-1,10:-2,3:-3,8:-4})[root]??0;
}
function musicNoteType(ticks){
  const types=[[1920,'whole',0],[1440,'half',1],[960,'half',0],[720,'quarter',1],[480,'quarter',0],[360,'eighth',1],[240,'eighth',0],[180,'16th',1],[120,'16th',0],[90,'32nd',1],[60,'32nd',0],[30,'64th',0]];
  return types.reduce((best,item)=>Math.abs(item[0]-ticks)<Math.abs(best[0]-ticks)?item:best,types[0]);
}
function exportMusicXml(){
  const divisions=480,beat=60/state.tempo,measureTicks=divisions*4,barDur=beat*4;
  const latest=state.notes.reduce((max,n)=>Math.max(max,n.start+n.dur),state.duration);
  const bars=Math.max(1,Math.ceil(latest/barDur));
  const segments=Array.from({length:bars},()=>({R:[],L:[]}));
  state.notes.forEach(n=>{
    const startAbs=Math.max(0,Math.round(n.start/beat*divisions));
    const durationAbs=Math.max(1,Math.round(n.dur/beat*divisions));
    const endAbs=startAbs+durationAbs;
    const firstBar=Math.floor(startAbs/measureTicks),lastBar=Math.min(bars-1,Math.floor((endAbs-1)/measureTicks));
    for(let bar=firstBar;bar<=lastBar;bar++){
      const segStart=Math.max(startAbs,bar*measureTicks)-bar*measureTicks;
      const segEnd=Math.min(endAbs,(bar+1)*measureTicks)-bar*measureTicks;
      if(segEnd<=segStart) continue;
      segments[bar][n.hand==='L'?'L':'R'].push({midi:n.midi,start:segStart,duration:segEnd-segStart,tieStop:bar>firstBar,tieStart:bar<lastBar});
    }
  });
  const rootFifths=keySignatureFifths();
  let xml=`<?xml version="1.0" encoding="UTF-8"?>\n<score-partwise version="3.1"><work><work-title>${xmlEscape(state.title)}</work-title></work><part-list><score-part id="P1"><part-name>Grand Piano</part-name></score-part></part-list><part id="P1">`;
  for(let bar=0;bar<bars;bar++){
    xml+=`<measure number="${bar+1}">`;
    if(bar===0){
      xml+=`<attributes><divisions>${divisions}</divisions><key><fifths>${rootFifths}</fifths><mode>${state.keyMode}</mode></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>`;
      xml+=`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${state.tempo}</per-minute></metronome></direction-type><sound tempo="${state.tempo}"/></direction>`;
    }
    const chord=state.chords.find(c=>Math.floor((c.start??c.time??0)/barDur)===bar);
    if(chord){
      const match=chord.name.match(/^([A-G])([#b]?)(m|dim)?/);
      if(match){const kind=match[3]==='m'?'minor':match[3]==='dim'?'diminished':'major';xml+=`<harmony><root><root-step>${match[1]}</root-step>${match[2]?`<root-alter>${match[2]==='#'?1:-1}</root-alter>`:''}</root><kind>${kind}</kind></harmony>`;}
    }
    const lanes=[];
    for(const hand of ['R','L']){
      const staff=hand==='R'?1:2;
      const groupsByStart=new Map();
      segments[bar][hand].forEach(note=>{
        const group=groupsByStart.get(note.start)||[]; group.push(note); groupsByStart.set(note.start,group);
      });
      const groups=[...groupsByStart.entries()].map(([start,notes])=>({start,notes,end:Math.max(...notes.map(n=>n.start+n.duration))})).sort((a,b)=>a.start-b.start);
      const handLanes=[];
      groups.forEach(group=>{
        let lane=handLanes.find(x=>x.end<=group.start);
        if(!lane){lane={events:[],end:0};handLanes.push(lane);}
        lane.events.push(group);lane.end=group.end;
      });
      handLanes.forEach((lane,index)=>lanes.push({staff,voice:(hand==='R'?1:5)+index,events:lane.events}));
    }
    let firstLane=true;
    for(const lane of lanes){
      if(!firstLane) xml+=`<backup><duration>${measureTicks}</duration></backup>`;
      firstLane=false;
      let cursor=0;
      for(const group of lane.events){
        if(group.start>cursor){xml+=`<forward><duration>${group.start-cursor}</duration><voice>${lane.voice}</voice><staff>${lane.staff}</staff></forward>`;cursor=group.start;}
        const ordered=group.notes.slice().sort((a,b)=>b.duration-a.duration);
        ordered.forEach((note,index)=>{
          const pitch=diatonicPitch(note.midi),octave=Math.floor(note.midi/12)-1;
          const ties=(note.tieStop?'<tie type="stop"/>':'')+(note.tieStart?'<tie type="start"/>':'');
          const notations=(note.tieStop?'<tied type="stop"/>':'')+(note.tieStart?'<tied type="start"/>':'');
          const type=musicNoteType(note.duration);
          xml+=`<note>${index?'<chord/>':''}<pitch><step>${pitch.letter}</step>${pitch.accidental?'<alter>1</alter>':''}<octave>${octave}</octave></pitch><duration>${note.duration}</duration>${ties}<voice>${lane.voice}</voice><type>${type[1]}</type>${type[2]?'<dot/>':''}<staff>${lane.staff}</staff>${notations?`<notations>${notations}</notations>`:''}</note>`;
        });
        cursor=group.end;
      }
      if(cursor<measureTicks) xml+=`<forward><duration>${measureTicks-cursor}</duration><voice>${lane.voice}</voice><staff>${lane.staff}</staff></forward>`;
    }
    xml+='</measure>';
  }
  xml+='</part></score-partwise>';
  downloadBlob(new Blob([xml],{type:'application/vnd.recordare.musicxml+xml'}),state.title+'.musicxml');
  toast(`MusicXML full durasi diunduh (${bars} birama)`);
}

/* ---------- Edit mode: klik piano roll ---------- */
$('#rollCanvas').addEventListener('pointerdown',e=>{
  if(!state.editMode) return;
  const rect=e.target.getBoundingClientRect();
  const x=e.clientX-rect.left+$('#rollScroll').scrollLeft, y=e.clientY-rect.top;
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
    state.notes=state.notes.filter(n=>n!==state.selected); state.selected=null; sortNotes(); drawRoll(); drawSheet(); toast('Not dihapus');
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
$('#dlJson').addEventListener('click',()=>{ downloadBlob(new Blob([JSON.stringify({title:state.title,notes:state.notes,chords:state.chords,tempo:state.tempo,key:state.key,keyMode:state.keyMode,duration:state.duration})],{type:'application/json'}), state.title+'.json'); closeModals(); });
$('#openJson').addEventListener('change',async e=>{ const f=e.target.files[0]; if(!f)return; try{ const j=JSON.parse(await f.text()); state.title=j.title||'Proyek'; state.notes=j.notes||[]; state.chords=j.chords||[]; state.tempo=j.tempo||120; state.key=j.key||'D'; state.keyMode=j.keyMode||'major'; state.keyRoot=KEY_ROOTS[state.key]??2; state.duration=j.duration||30; $('#songTitle').value=state.title; sortNotes(); refreshAll(); closeModals(); toast('Proyek dibuka'); }catch(err){toast('File proyek JSON tidak valid.');} });
$('#audioFile').addEventListener('change',e=>{ if(e.target.files[0]) handleAudioFile(e.target.files[0]); e.target.value=''; });
$$('#vocalOpts [data-vocal]').forEach(b=>b.addEventListener('click',()=>{
  state.vocalMode=b.dataset.vocal;
  $$('#vocalOpts [data-vocal]').forEach(x=>x.classList.toggle('active',x===b));
}));
$('#demoBtn').addEventListener('click',()=>{ loadDemo(); closeModals(); });
$('#blankBtn').addEventListener('click',()=>{ state.notes=[]; state.chords=[]; state.duration=16; state.title='Partitur baru'; $('#songTitle').value=state.title; setMode(true); refreshAll(); closeModals(); toast('Mode Edit aktif — klik piano roll untuk menambah not'); });
$('#micBtn').addEventListener('click',async()=>{
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    toast('Merekam… mainkan piano/nyanyikan (maks 15 detik)');
    const rec=new MediaRecorder(stream); const chunks=[];
    rec.ondataavailable=e=>chunks.push(e.data);
    rec.onstop=async()=>{ stream.getTracks().forEach(t=>t.stop()); const blob=new Blob(chunks); const file=new File([blob],'rekaman.webm',{type:blob.type||'audio/webm'}); await handleAudioFile(file); };
    rec.start(); setTimeout(()=>rec.stop(),15000);
  }catch(e){ toast('Mikrofon tidak tersedia / izin ditolak'); }
});
$('#ytBtn').addEventListener('click',()=>{
  toast('Tautan streaming tidak bisa dibaca langsung oleh browser. Unggah file audio yang kamu miliki.');
});
['dragover','drop'].forEach(ev=>document.addEventListener(ev,e=>{
  e.preventDefault();
  if(ev==='drop'&&e.dataTransfer.files[0]){ openModal('#createModal'); handleAudioFile(e.dataTransfer.files[0]); }
}));

$('#playBtn').addEventListener('click',play);
$('#prevBtn').addEventListener('click',()=>{ pause(); state.playOffset=0; updateTime(); $('#playheadRoll').style.left=(-$('#rollScroll').scrollLeft)+'px'; updateSheetPlayhead(0); });
$('#speedBtn').addEventListener('click',()=>{
  const wasPlaying=state.playing;
  if(wasPlaying)pause();
  const speeds=[0.5,0.75,1,1.25,1.5,2];
  state.speed=speeds[(speeds.indexOf(state.speed)+1)%speeds.length];
  $('#speedBtn').textContent=state.speed+'×';
  if(wasPlaying)play();
});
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
    b.addEventListener('click',()=>{ state.title=p.title; $('#songTitle').value=p.title; state.notes=p.notes||[]; state.chords=p.chords||[]; state.tempo=p.tempo||120; state.key=p.key||'D'; state.keyMode=p.keyMode||'major'; state.keyRoot=KEY_ROOTS[state.key]??2; state.duration=p.duration||30; state.playOffset=0; sortNotes(); refreshAll(); });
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
$('#rollScroll').addEventListener('scroll',scheduleRollDraw,{passive:true});
window.addEventListener('resize',scheduleRollDraw,{passive:true});
