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
      const hand=item.hand==='L'||item.hand==='R'?item.hand:null;
      out.push({midi,start,dur:Math.max(0.035,dur),amp:clamp(Number.isFinite(amp)?amp:0.45,0,1),...(hand?{hand}:{})});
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
        if(Math.abs(note.start-candidate.start)<=0.055&&!(note.hand&&candidate.hand&&note.hand!==candidate.hand)){duplicate=candidate;break;}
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
    const hint=preferredTempo&&typeof preferredTempo==='object'?preferredTempo:null;
    const hintedTempo=hint?Number(hint.tempo):Number(preferredTempo);
    if(Number.isFinite(hintedTempo)&&hintedTempo>0){
      const tempo=clamp(hintedTempo,40,240),beat=60/tempo;
      const phase=Number.isFinite(Number(hint?.phase))?Number(hint.phase):estimateGridPhase(onsets,beat);
      const confidence=clamp(Number.isFinite(Number(hint?.confidence))?Number(hint.confidence):0.98,0,0.98);
      return {tempo,beat,phase,confidence,onsets};
    }
    if(onsets.length<4){
      const tempo=clamp(Number(preferredTempo)||120,40,240),beat=60/tempo;
      return {tempo,beat,phase:0,confidence:0.12,onsets};
    }
    const intervals=[];
    for(let i=1;i<onsets.length;i++){
      const gap=onsets[i].time-onsets[i-1].time;
      if(gap>=0.095&&gap<=3.2) intervals.push({gap,weight:Math.sqrt(Math.max(0.15,onsets[i].weight*onsets[i-1].weight))});
    }
    if(intervals.length<3){
      const tempo=clamp(Number(preferredTempo)||120,40,240),beat=60/tempo;
      return {tempo,beat,phase:0,confidence:0.16,onsets};
    }
    const units=[
      {value:1,weight:1},{value:0.5,weight:0.96},{value:2,weight:0.94},
      {value:3,weight:0.88},{value:4,weight:0.82},{value:0.25,weight:0.72},
      {value:0.75,weight:0.68},{value:1.5,weight:0.66},
      {value:1/3,weight:0.48},{value:2/3,weight:0.48},{value:4/3,weight:0.42},
    ];
    let best={score:-Infinity,tempo:120,beat:0.5};
    for(let tempo=40;tempo<=240;tempo+=0.5){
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
    const tempo=clamp(Math.round(best.tempo*2)/2,40,240);
    const beat=60/tempo;
    return {tempo,beat,phase:estimateGridPhase(onsets,beat),confidence,onsets};
  }

  function quantizeNoteEvents(events,grid){
    const beat=grid.beat||0.5,step=beat/4,phase=grid.phase||0;
    const tolerance=Math.min(0.075,Math.max(0.02,step*(0.12+0.14*(grid.confidence||0))));
    return events.map(note=>{
      const result={...note};
      const nearestStart=phase+Math.round((note.start-phase)/step)*step;
      // Correct only a near-grid onset. Keep the measured audio duration intact:
      // snapping note-offs made short notes too long and sustained notes too short.
      if(Math.abs(nearestStart-note.start)<=tolerance) result.start=Math.max(0,nearestStart);
      return result;
    }).sort((a,b)=>a.start-b.start||a.midi-b.midi);
  }

  function chooseHand(note,last){
    const midi=note.midi;
    if(midi<=55) return 'L';
    if(midi>=67) return 'R';
    const freshness=hand=>last[hand]&&note.start-last[hand].start<1.65;
    const cost=hand=>{
      const anchor=hand==='L'?49:72;
      let value=Math.abs(midi-anchor)*(hand==='L'?0.026:0.022);
      if(hand==='L'&&midi>64) value+=0.30+(midi-64)*0.025;
      if(hand==='R'&&midi<60) value+=0.30+(60-midi)*0.025;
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
    const tolerance=Math.max(0.04,Math.min(0.075,beat*0.11));
    const groups=[];
    for(const note of sorted){
      let group=groups[groups.length-1];
      if(!group||note.start-group.last>tolerance){group={notes:[],last:note.start};groups.push(group);}
      group.notes.push(note);group.last=note.start;
    }
    const last={L:null,R:null};
    for(const group of groups){
      const notes=group.notes.sort((a,b)=>a.midi-b.midi);
      const low=notes.filter(n=>n.midi<=55), high=notes.filter(n=>n.midi>=67);
      const hasBass=low.length>0, hasTreble=high.length>0;
      let splitAt=null;
      if(hasBass&&notes[notes.length-1].midi>=60){
        const lowestTreble=notes.find(n=>n.midi>=60)?.midi;
        splitAt=(low[low.length-1].midi+lowestTreble)/2;
      }
      notes.forEach(note=>{
        let hand;
        if(note.hand==='L'||note.hand==='R') hand=note.hand;
        else if(note.midi<=55) hand='L';
        else if(note.midi>=67) hand='R';
        else if(splitAt!==null) hand=note.midi<=splitAt?'L':'R';
        else if(hasBass) hand='L';
        else if(hasTreble) hand='R';
        else hand=chooseHand(note,last);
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

  // Estimate the pulse from audio transients rather than treating every detected
  // pitch as a beat. A three-band energy-flux envelope helps both kick and snare
  // attacks contribute, while normalized autocorrelation handles quiet passages.
  function estimateAudioTempo(samples,sampleRate=22050){
    if(!samples||!Number.isFinite(sampleRate)||sampleRate<=0||samples.length<sampleRate*1.5){
      return {tempo:null,beat:null,phase:0,confidence:0,score:0};
    }
    // BPM is a global estimate; cap the pulse scan so very long uploads do not
    // lock the browser tab while analyzing the entire file a second time.
    const analysisLength=Math.min(samples.length,Math.floor(sampleRate*90));
    const hop=256,frameCount=Math.ceil(analysisLength/hop),fps=sampleRate/hop;
    const low=new Float32Array(frameCount),mid=new Float32Array(frameCount),high=new Float32Array(frameCount);
    const alphaLow=1-Math.exp(-2*Math.PI*140/sampleRate);
    const alphaUpper=1-Math.exp(-2*Math.PI*1500/sampleRate);
    let lowPass=0,upperPass=0,index=0;
    for(let frame=0;frame<frameCount;frame++){
      let lowEnergy=0,midEnergy=0,highEnergy=0,count=0;
      for(let j=0;j<hop&&index<samples.length;j++,index++){
        const value=Number(samples[index])||0;
        lowPass+=alphaLow*(value-lowPass);
        upperPass+=alphaUpper*(value-upperPass);
        const lo=lowPass,mi=upperPass-lowPass,hi=value-upperPass;
        lowEnergy+=lo*lo;midEnergy+=mi*mi;highEnergy+=hi*hi;count++;
      }
      const divisor=Math.max(1,count);
      low[frame]=Math.sqrt(lowEnergy/divisor);
      mid[frame]=Math.sqrt(midEnergy/divisor);
      high[frame]=Math.sqrt(highEnergy/divisor);
    }
    const novelty=new Float32Array(frameCount);
    const logEnergy=value=>Math.log(1e-7+value);
    for(let i=1;i<frameCount;i++){
      novelty[i]=Math.max(0,logEnergy(low[i])-logEnergy(low[i-1]))*0.85
        +Math.max(0,logEnergy(mid[i])-logEnergy(mid[i-1]))
        +Math.max(0,logEnergy(high[i])-logEnergy(high[i-1]))*0.65;
    }
    let mean=0;
    for(const value of novelty) mean+=value;
    mean/=frameCount;
    let variance=0,maxNovelty=0;
    for(let i=0;i<frameCount;i++){
      novelty[i]-=mean;
      variance+=novelty[i]*novelty[i];
      maxNovelty=Math.max(maxNovelty,novelty[i]);
    }
    const rms=Math.sqrt(variance/frameCount);
    if(maxNovelty<1e-4||rms<1e-5) return {tempo:null,beat:null,phase:0,confidence:0,score:0};

    const threshold=mean+0.65*rms,onsets=[];
    const minDistance=Math.max(1,Math.round(fps*0.075));
    let lastPeak=-minDistance;
    for(let i=1;i<frameCount-1;i++){
      const strength=novelty[i]+mean;
      if(strength<threshold||novelty[i]<novelty[i-1]||novelty[i]<=novelty[i+1]||i-lastPeak<minDistance) continue;
      onsets.push({time:i/fps,weight:strength,count:1});lastPeak=i;
    }
    const peakIntervals=[];
    for(let i=1;i<onsets.length;i++){
      const gap=onsets[i].time-onsets[i-1].time;
      if(gap>=0.12&&gap<=1.6) peakIntervals.push(gap);
    }
    peakIntervals.sort((a,b)=>a-b);
    const medianInterval=peakIntervals.length?peakIntervals[Math.floor(peakIntervals.length/2)]:null;
    const maxLag=Math.min(frameCount-2,Math.ceil(fps*60/40*3));
    const correlations=new Float32Array(maxLag+1);
    for(let lag=1;lag<=maxLag;lag++){
      let dot=0,aa=0,bb=0;
      for(let i=lag;i<frameCount;i++){
        const a=novelty[i],b=novelty[i-lag];
        dot+=a*b;aa+=a*a;bb+=b*b;
      }
      correlations[lag]=dot/Math.sqrt(Math.max(1e-12,aa*bb));
    }
    const correlationAt=lag=>{
      if(lag<1||lag>maxLag) return 0;
      const base=Math.floor(lag),fraction=lag-base;
      return correlations[base]*(1-fraction)+(correlations[Math.min(maxLag,base+1)]||0)*fraction;
    };
    let best={score:-Infinity,tempo:120,raw:0};
    for(let tempo=40;tempo<=200;tempo+=0.5){
      const beat=60/tempo,lag=fps*beat;
      const raw=correlationAt(lag)+0.28*correlationAt(lag*2)+0.10*correlationAt(lag*3);
      let intervalFit=0;
      if(medianInterval){
        const fit=target=>Math.exp(-0.5*(Math.log(medianInterval/target)/0.16)**2);
        // A median pulse spacing usually marks the beat; a clear half-beat
        // pattern can still support the slower quarter-note candidate.
        intervalFit=Math.max(fit(beat),fit(beat/2)*0.72,fit(beat/3)*0.38,fit(beat*2)*0.56);
      }
      // Keep half/double candidates from winning on autocorrelation alone.
      const score=raw+intervalFit*0.55-0.15*Math.abs(Math.log2(tempo/112));
      if(score>best.score) best={score,tempo,raw,intervalFit};
    }
    const tempo=Math.round(best.tempo*2)/2,beat=60/tempo;
    const phase=onsets.length>=3?estimateGridPhase(onsets,beat):0;
    const confidence=clamp((best.raw-0.16)/1.05,0,0.92);
    return {tempo,beat,phase,confidence,score:best.raw,onsets};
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

  return {cleanNoteEvents,clusterOnsets,estimateBeatGrid,estimateAudioTempo,quantizeNoteEvents,assignHands,inferKey,inferChords,analyze};
});
