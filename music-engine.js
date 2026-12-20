/*
 * FyyTruetune Music Engine — custom, deterministic music-aware post-processing.
 * It cleans note events, estimates a beat grid, gently quantizes notes, tracks
 * register/hand continuity, estimates key, and scores chord candidates per bar.
 * This is not source separation; overlapping instruments remain an AMT limit.
 */
(function(root, factory){
  const engine = factory();
  root.FyyMusic = engine;
  if(typeof module !== 'undefined' && module.exports) module.exports = engine;
})(typeof globalThis !== 'undefined' ? globalThis : this, function(){
  'use strict';
  const PITCH_NAMES=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
  const MOD12=n=>((n%12)+12)%12;
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));

  function normalizeEvents(raw){
    const out=[];
    for(const item of raw||[]){
      const midi=Math.round(Number(item.midi));
      const start=Number(item.start), dur=Number(item.dur), amp=Number(item.amp);
      if(!Number.isFinite(midi)||midi<21||midi>108||!Number.isFinite(start)||start<0||!Number.isFinite(dur)||dur<=0) continue;
      out.push({midi,start,dur:Math.max(0.035,dur),amp:clamp(Number.isFinite(amp)?amp:0.45,0,1)});
    }
    return out.sort((a,b)=>a.start-b.start||a.midi-b.midi);
  }

  // Repeated model detections near the same onset are collapsed, while real
  // repeated notes remain separate when their onsets are visibly apart.
  function cleanNoteEvents(raw){
    const normalized=normalizeEvents(raw);
    const byPitch=new Map();
    for(const note of normalized){
      const list=byPitch.get(note.midi)||[];
      let duplicate=null;
      for(let i=list.length-1;i>=0;i--){
        const candidate=list[i];
        if(note.start-candidate.start>0.055) break;
        if(Math.abs(note.start-candidate.start)<=0.055){duplicate=candidate;break;}
      }
      if(duplicate){
        const startWeight=Math.max(0.1,duplicate.amp)+Math.max(0.1,note.amp);
        duplicate.start=(duplicate.start*Math.max(0.1,duplicate.amp)+note.start*Math.max(0.1,note.amp))/startWeight;
        duplicate.dur=Math.max(duplicate.start+duplicate.dur,note.start+note.dur)-duplicate.start;
        duplicate.amp=Math.max(duplicate.amp,note.amp);
      }else list.push({...note});
      byPitch.set(note.midi,list);
    }
    let events=[...byPitch.values()].flat().filter(n=>n.dur>=0.065&&n.amp>=0.028);
    events.sort((a,b)=>a.start-b.start||a.midi-b.midi);

    // Discard only extremely weak co-onset estimates; preserve quiet chord tones.
    const groups=[];
    for(const note of events){
      let group=groups[groups.length-1];
      if(!group||note.start-group.lastStart>0.055){group={notes:[],lastStart:note.start};groups.push(group);}
      group.notes.push(note);group.lastStart=note.start;
    }
    events=groups.flatMap(group=>{
      const peak=Math.max(...group.notes.map(n=>n.amp));
      return group.notes.filter(n=>n.amp>=Math.max(0.028,peak*0.045));
    });

    // Conservative harmonic-ghost filter. Only remove very quiet octave/fifth
    // overtones that shadow a stronger lower note for almost the same duration.
    const harmonicIntervals=new Set([12,19,24,28,31,36,40]);
    const keep=new Array(events.length).fill(true);
    for(let i=0;i<events.length;i++){
      const upper=events[i];
      for(let j=i-1;j>=0;j--){
        const lower=events[j];
        if(upper.start-lower.start>0.055) break;
        const interval=upper.midi-lower.midi;
        if(interval<=0||!harmonicIntervals.has(interval)||upper.amp>=lower.amp*0.12) continue;
        const overlap=Math.max(0,Math.min(upper.start+upper.dur,lower.start+lower.dur)-Math.max(upper.start,lower.start));
        if(overlap/Math.max(0.05,Math.min(upper.dur,lower.dur))>=0.72){keep[i]=false;break;}
      }
    }
    return events.filter((_,i)=>keep[i]).sort((a,b)=>a.start-b.start||a.midi-b.midi);
  }

  function clusterOnsets(events,tolerance=0.05){
    const sorted=events.slice().sort((a,b)=>a.start-b.start);
    const clusters=[];
    for(const note of sorted){
      let current=clusters[clusters.length-1];
      if(!current||note.start-current.last>tolerance){current={items:[],last:note.start};clusters.push(current);}
      current.items.push(note);current.last=note.start;
    }
    return clusters.map(cluster=>{
      const amps=cluster.items.map(n=>Math.max(0.12,n.amp));
      const total=amps.reduce((a,b)=>a+b,0);
      const time=cluster.items.reduce((sum,n,i)=>sum+n.start*amps[i],0)/total;
      return {time,weight:Math.max(...cluster.items.map(n=>n.amp)),count:cluster.items.length};
    });
  }

  function estimateGridPhase(onsets,beat){
    const grid=beat/4;
    let bestPhase=0,bestScore=-Infinity;
    for(let i=0;i<48;i++){
      const phase=grid*i/48;
      let fit=0,total=0;
      for(const onset of onsets){
        const steps=Math.round((onset.time-phase)/grid);
        const error=Math.abs(onset.time-(phase+steps*grid));
        const weight=Math.max(0.15,onset.weight);
        fit+=weight*Math.exp(-0.5*(error/Math.max(0.018,grid*0.22))**2);
        total+=weight;
      }
      if(fit/Math.max(1e-9,total)>bestScore){bestScore=fit/Math.max(1e-9,total);bestPhase=phase;}
    }
    return bestPhase;
  }

  function estimateBeatGrid(events,preferredTempo=null){
    const onsets=clusterOnsets(events,0.045);
    if(Number.isFinite(Number(preferredTempo))&&Number(preferredTempo)>0){
      const tempo=clamp(Number(preferredTempo),50,200),beat=60/tempo;
      return {tempo,beat,phase:estimateGridPhase(onsets,beat),confidence:0.98,onsets};
    }
    if(onsets.length<4){
      const tempo=clamp(Number(preferredTempo)||120,50,200),beat=60/tempo;
      return {tempo,beat,phase:0,confidence:0.12,onsets};
    }
    const intervals=[];
    for(let i=1;i<onsets.length;i++){
      const gap=onsets[i].time-onsets[i-1].time;
      if(gap>=0.095&&gap<=3.2) intervals.push({gap,weight:Math.sqrt(Math.max(0.15,onsets[i].weight*onsets[i-1].weight))});
    }
    if(intervals.length<3){
      const tempo=clamp(Number(preferredTempo)||120,50,200),beat=60/tempo;
      return {tempo,beat,phase:0,confidence:0.16,onsets};
    }
    const units=[
      {value:1,weight:1},{value:0.5,weight:0.96},{value:2,weight:0.94},
      {value:3,weight:0.88},{value:4,weight:0.82},{value:0.25,weight:0.72},
      {value:0.75,weight:0.68},{value:1.5,weight:0.66},
      {value:1/3,weight:0.48},{value:2/3,weight:0.48},{value:4/3,weight:0.42},
    ];
    let best={score:-Infinity,tempo:120,beat:0.5};
    for(let tempo=50;tempo<=200;tempo+=0.5){
      const beat=60/tempo;
      let fit=0,total=0;
      for(const {gap,weight} of intervals){
        let affinity=0;
        for(const unit of units){
          const error=Math.abs(gap-beat*unit.value);
          const sigma=Math.max(0.024,beat*0.022);
          affinity=Math.max(affinity,unit.weight*Math.exp(-0.5*(error/sigma)**2));
        }
        fit+=weight*affinity;
        total+=weight;
      }
      let score=fit/Math.max(1e-9,total);
      if(preferredTempo){
        score-=0.035*Math.abs(Math.log2(tempo/Number(preferredTempo)));
      }else{
        // Resolve half/double-tempo ties toward a normal human tempo, weakly.
        score-=0.024*Math.abs(Math.log2(tempo/112));
      }
      if(score>best.score) best={score,tempo,beat};
    }
    const confidence=clamp(best.score,0,1);
    const tempo=clamp(Math.round(best.tempo*2)/2,50,200);
    const beat=60/tempo;
    return {tempo,beat,phase:estimateGridPhase(onsets,beat),confidence,onsets};
  }

  function quantizeNoteEvents(events,grid){
    const beat=grid.beat||0.5,step=beat/4,phase=grid.phase||0;
    const tolerance=Math.min(0.085,Math.max(0.026,step*(0.15+0.18*(grid.confidence||0))));
    return events.map(note=>{
      const result={...note};
      const nearestStart=phase+Math.round((note.start-phase)/step)*step;
      if(Math.abs(nearestStart-note.start)<=tolerance) result.start=Math.max(0,nearestStart);
      const end=note.start+note.dur;
      const nearestEnd=phase+Math.round((end-phase)/step)*step;
      if(Math.abs(nearestEnd-end)<=tolerance*1.6){
        const qEnd=Math.max(result.start+0.07,nearestEnd);
        result.dur=qEnd-result.start;
      }
      return result;
    }).sort((a,b)=>a.start-b.start||a.midi-b.midi);
  }

  function chooseHand(note,last){
    const midi=note.midi;
    if(midi<=51) return 'L';
    if(midi>=76) return 'R';
    const freshness=hand=>last[hand]&&note.start-last[hand].start<1.65;
    const cost=hand=>{
      const anchor=hand==='L'?49:72;
      let value=Math.abs(midi-anchor)*(hand==='L'?0.026:0.022);
      if(hand==='L'&&midi>67) value+=0.22+(midi-67)*0.025;
      if(hand==='R'&&midi<54) value+=0.24+(54-midi)*0.025;
      if(freshness(hand)){
        const leap=Math.abs(midi-last[hand].midi);
        value+=Math.min(30,leap)*0.018-0.30;
      }else if(hand==='L') value+=0.035;
      return value;
    };
    return cost('L')<cost('R')?'L':'R';
  }

  function assignHands(events,beat=0.5){
    const sorted=events.map(n=>({...n})).sort((a,b)=>a.start-b.start||a.midi-b.midi);
    const tolerance=Math.max(0.035,Math.min(0.06,beat*0.09));
    const groups=[];
    for(const note of sorted){
      let group=groups[groups.length-1];
      if(!group||note.start-group.last>tolerance){group={notes:[],last:note.start};groups.push(group);}
      group.notes.push(note);group.last=note.start;
    }
    const last={L:null,R:null};
    for(const group of groups){
      const notes=group.notes.sort((a,b)=>a.midi-b.midi);
      let split=-1,bestScore=-Infinity;
      if(notes.length>=2){
        for(let i=1;i<notes.length;i++){
          const gap=notes[i].midi-notes[i-1].midi;
          const lowAvg=notes.slice(0,i).reduce((s,n)=>s+n.midi,0)/i;
          const highAvg=notes.slice(i).reduce((s,n)=>s+n.midi,0)/(notes.length-i);
          if(gap<8||lowAvg>62||highAvg<59) continue;
          const score=gap-Math.abs((lowAvg+highAvg)/2-60)*0.10-Math.abs(lowAvg-49)*0.018-Math.abs(highAvg-72)*0.012;
          if(score>bestScore){bestScore=score;split=i;}
        }
        if(bestScore<8) split=-1;
      }
      if(split<0&&notes.length>=2){
        const avg=notes.reduce((sum,n)=>sum+n.midi,0)/notes.length;
        if(avg<=56) split=notes.length;
        else if(avg>=70) split=0;
      }
      notes.forEach((note,index)=>{
        const hand=split>=0?(index<split?'L':'R'):chooseHand(note,last);
        note.hand=hand;
        // Fingering is intentionally not fabricated from pitch class.
        note.finger=null;
        const previous=last[hand];
        if(!previous||note.start>=previous.start) last[hand]={midi:note.midi,start:note.start};
      });
    }
    return sorted;
  }

  function inferKey(events){
    const major=[6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88];
    const minor=[6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17];
    const histogram=Array(12).fill(0);
    for(const note of events){
      const pc=MOD12(note.midi);
      const bassBoost=note.midi<55?1.12:1;
      histogram[pc]+=Math.max(0.07,note.dur||0.12)*Math.max(0.12,note.amp||0.4)*bassBoost;
    }
    const avg=histogram.reduce((a,b)=>a+b,0)/12;
    const observed=histogram.map(v=>v-avg),observedNorm=Math.sqrt(observed.reduce((s,v)=>s+v*v,0));
    if(observedNorm<1e-8) return {root:0,key:'C',mode:'major',confidence:0,margin:0};
    const candidates=[];
    for(let root=0;root<12;root++) for(const [mode,profile] of [['major',major],['minor',minor]]){
      const mean=profile.reduce((a,b)=>a+b,0)/12,centered=profile.map(v=>v-mean);
      let dot=0,norm=0;
      for(let i=0;i<12;i++){const p=centered[MOD12(i-root)];dot+=observed[i]*p;norm+=p*p;}
      candidates.push({root,key:PITCH_NAMES[root],mode,score:dot/Math.max(1e-9,observedNorm*Math.sqrt(norm))});
    }
    candidates.sort((a,b)=>b.score-a.score);
    return {...candidates[0],confidence:clamp((candidates[0].score+1)/2,0,1),margin:Math.max(0,candidates[0].score-candidates[1].score)};
  }

  const CHORDS=[
    {suffix:'',intervals:[0,4,7],weights:[1.22,1.05,0.82]},
    {suffix:'m',intervals:[0,3,7],weights:[1.22,1.05,0.82]},
    {suffix:'dim',intervals:[0,3,6],weights:[1.2,1.0,0.82]},
    {suffix:'aug',intervals:[0,4,8],weights:[1.2,1.02,0.78]},
    {suffix:'sus2',intervals:[0,2,7],weights:[1.2,0.90,0.82]},
    {suffix:'sus4',intervals:[0,5,7],weights:[1.2,0.90,0.82]},
    {suffix:'7',intervals:[0,4,7,10],weights:[1.18,1.02,0.78,0.48]},
    {suffix:'maj7',intervals:[0,4,7,11],weights:[1.18,1.02,0.78,0.46]},
    {suffix:'m7',intervals:[0,3,7,10],weights:[1.18,1.02,0.78,0.46]},
    {suffix:'m7b5',intervals:[0,3,6,10],weights:[1.18,1.0,0.76,0.42]},
  ];
  function inferChords(events,duration,beatGrid){
    const beat=beatGrid?.beat||0.5,barDuration=beat*4,bars=Math.max(1,Math.ceil(duration/barDuration));
    const chords=[];
    for(let bar=0;bar<bars;bar++){
      const start=bar*barDuration,end=Math.min(duration,start+barDuration);
      const hist=Array(12).fill(0),bassHist=Array(12).fill(0),active=new Set();
      let total=0,bassTotal=0;
      for(const note of events){
        if(note.start>=end) break;
        const overlap=Math.max(0,Math.min(end,note.start+note.dur)-Math.max(start,note.start));
        if(overlap<=0) continue;
        const pc=MOD12(note.midi),velocity=Math.max(0.12,note.amp||0.4);
        const weight=overlap*velocity;
        hist[pc]+=weight;total+=weight;active.add(pc);
        if(note.midi<=55){const bassWeight=weight*(note.midi<48?1.25:1);bassHist[pc]+=bassWeight;bassTotal+=bassWeight;}
      }
      if(active.size<2||total<0.11) continue;
      let best=null;
      for(let root=0;root<12;root++) for(const chord of CHORDS){
        const pcs=chord.intervals.map(i=>MOD12(root+i));
        const support=pcs.reduce((sum,pc,i)=>sum+hist[pc]*chord.weights[i],0)/total;
        const covered=pcs.reduce((sum,pc)=>sum+hist[pc],0)/total;
        const outside=Math.max(0,1-covered);
        const bassRoot=bassTotal?bassHist[root]/bassTotal:0;
        const bassFifth=bassTotal?bassHist[MOD12(root+7)]/bassTotal:0;
        const complexity=Math.max(0,chord.intervals.length-3)*0.018;
        const score=support-outside*0.20+bassRoot*0.16+bassFifth*0.035-complexity;
        if(!best||score>best.score) best={root,chord,score,covered,bassRoot};
      }
      const margin=best?best.score:0;
      if(!best||best.score<0.24) continue;
      chords.push({name:PITCH_NAMES[best.root]+best.chord.suffix,time:start,start,score:best.score,confidence:clamp((best.score-0.20)*1.2,0,1),margin});
    }
    // Smooth only a weak, isolated bar label between matching neighbors.
    for(let i=1;i<chords.length-1;i++){
      if(chords[i-1].name===chords[i+1].name&&chords[i].name!==chords[i-1].name&&chords[i].confidence<0.22){
        chords[i]={...chords[i-1],time:chords[i].time,start:chords[i].start,smoothed:true};
      }
    }
    return chords;
  }

  function analyze(raw,duration,preferredTempo=null){
    const cleaned=cleanNoteEvents(raw);
    const beat=estimateBeatGrid(cleaned,preferredTempo);
    const quantized=cleanNoteEvents(quantizeNoteEvents(cleaned,beat));
    const notes=assignHands(quantized,beat.beat);
    const key=inferKey(notes);
    const chords=inferChords(notes,duration||0,beat);
    return {notes,chords,tempo:beat.tempo,beat,key,stats:{input:(raw||[]).length,cleaned:cleaned.length,output:notes.length}};
  }

  return {cleanNoteEvents,clusterOnsets,estimateBeatGrid,quantizeNoteEvents,assignHands,inferKey,inferChords,analyze};
});
