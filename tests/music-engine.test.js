const test = require('node:test');
const assert = require('node:assert/strict');
const music = require('../music-engine.js');

test('removes near-duplicate and very weak octave ghost notes without dropping chord tones',()=>{
  const result=music.cleanNoteEvents([
    {midi:60,start:0,dur:0.40,amp:0.80},
    {midi:60,start:0.018,dur:0.45,amp:0.70},
    {midi:64,start:0.01,dur:0.40,amp:0.40},
    {midi:72,start:0.01,dur:0.40,amp:0.04},
    {midi:67,start:0.20,dur:0.02,amp:0.80},
  ]);
  assert.deepEqual(result.map(n=>n.midi),[60,64]);
  assert.equal(result.length,2);
  assert.ok(result[0].dur>=0.40);
});

test('estimates a quarter-note beat from jittered onsets',()=>{
  const events=Array.from({length:28},(_,i)=>({
    midi:60+(i%7),start:i*0.5+(i%2?0.008:-0.006),dur:0.25,amp:0.7,
  }));
  const grid=music.estimateBeatGrid(events);
  assert.ok(Math.abs(grid.tempo-120)<=1,`expected 120 BPM, got ${grid.tempo}`);
  assert.ok(grid.confidence>0.7);
});

test('uses MIDI tempo metadata instead of guessing a half-time alternative',()=>{
  const events=Array.from({length:12},(_,i)=>({
    midi:60+(i%4),start:i*1.2,dur:0.4,amp:0.7,
  }));
  const grid=music.estimateBeatGrid(events,100);
  assert.equal(grid.tempo,100);
  assert.ok(grid.confidence>0.9);
});

test('estimates audio tempo from transient pulses and resists half-time guesses',()=>{
  const sampleRate=22050;
  function clickTrack(tempo,seconds=8,subdivision=1){
    const audio=new Float32Array(seconds*sampleRate);
    for(let time=0;time<seconds;time+=60/tempo/subdivision){
      const start=Math.round(time*sampleRate);
      for(let i=0;i<110&&start+i<audio.length;i++){
        audio[start+i]+=(1-i/110)*0.7*Math.sin(2*Math.PI*1800*i/sampleRate);
      }
    }
    return audio;
  }
  for(const tempo of [60,80,90,120,160]){
    const result=music.estimateAudioTempo(clickTrack(tempo),sampleRate);
    assert.ok(Math.abs(result.tempo-tempo)<=2,`expected ${tempo} BPM, got ${result.tempo}`);
    assert.ok(result.confidence>=0.48,`expected usable confidence at ${tempo} BPM`);
  }
  const subdivided=music.estimateAudioTempo(clickTrack(120,8,2),sampleRate);
  assert.ok(Math.abs(subdivided.tempo-120)<=2,`eighth-note pulses should not double the tempo (got ${subdivided.tempo})`);
});

test('snaps only near a sixteenth-note grid',()=>{
  const grid={tempo:120,beat:0.5,phase:0,confidence:0.95};
  const [near,far]=music.quantizeNoteEvents([
    {midi:60,start:0.031,dur:0.458,amp:0.7},
    {midi:64,start:0.081,dur:0.43,amp:0.7},
  ],grid);
  assert.equal(near.start,0);
  assert.equal(near.dur,0.458,'onset cleanup must not quantize or stretch the measured note-off');
  assert.equal(far.start,0.081);
});

test('splits a bass note and treble chord into separate piano hands',()=>{
  const result=music.assignHands([
    {midi:48,start:0,dur:0.8,amp:0.8},
    {midi:64,start:0.01,dur:0.5,amp:0.7},
    {midi:67,start:0.015,dur:0.5,amp:0.7},
    {midi:76,start:0.02,dur:0.5,amp:0.6},
  ],0.5);
  assert.equal(result.find(n=>n.midi===48).hand,'L');
  for(const midi of [64,67,76]) assert.equal(result.find(n=>n.midi===midi).hand,'R');
  const splitChord=music.assignHands([
    {midi:43,start:0,dur:1.2,amp:0.8},
    {midi:55,start:0.01,dur:0.45,amp:0.6},
    {midi:60,start:0.015,dur:0.45,amp:0.7},
    {midi:64,start:0.02,dur:0.45,amp:0.7},
    {midi:67,start:0.025,dur:0.45,amp:0.6},
  ],0.5);
  assert.deepEqual(splitChord.filter(n=>n.hand==='L').map(n=>n.midi),[43,55]);
  assert.deepEqual(splitChord.filter(n=>n.hand==='R').map(n=>n.midi),[60,64,67]);
  assert.ok(result.every(n=>n.finger===null),'do not invent fingering');
});

test('preserves imported MIDI hand/track assignments, even for a shared pitch',()=>{
  const result=music.analyze([
    {midi:60,start:0,dur:0.5,amp:0.7,hand:'L'},
    {midi:60,start:0,dur:0.5,amp:0.7,hand:'R'},
  ],1,120);
  assert.equal(result.notes.length,2);
  assert.deepEqual(result.notes.map(n=>n.hand),['L','R']);
});

test('finds D major and a D chord from a clean triad plus bass',()=>{
  const events=[50,62,66,69,74].map((midi,i)=>({
    midi,start:i===4?0.25:0,dur:i===0?1.8:0.8,amp:0.75,
  }));
  const key=music.inferKey(events);
  const chords=music.inferChords(events,2,{tempo:120,beat:0.5});
  assert.equal(key.key,'D');
  assert.equal(key.mode,'major');
  assert.equal(chords[0]?.name,'D');
});

test('full analysis returns sorted, cleaned notes with bar-level chords',()=>{
  const raw=[];
  for(let bar=0;bar<4;bar++){
    const t=bar*2;
    raw.push({midi:50,start:t,dur:1.8,amp:0.8});
    raw.push({midi:62,start:t+0.01,dur:0.8,amp:0.7});
    raw.push({midi:66,start:t+0.015,dur:0.8,amp:0.7});
    raw.push({midi:69,start:t+0.02,dur:0.8,amp:0.7});
    raw.push({midi:74,start:t+0.5,dur:0.4,amp:0.6});
  }
  const output=music.analyze(raw,8,120);
  assert.equal(output.tempo,120);
  assert.equal(output.notes.length,raw.length);
  assert.deepEqual(output.notes.map(n=>n.start),output.notes.map(n=>n.start).slice().sort((a,b)=>a-b));
  assert.ok(output.notes.every(n=>n.hand==='L'||n.hand==='R'));
  assert.ok(output.chords.length>=3);
  assert.equal(output.stats.input,raw.length);
});
