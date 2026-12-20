/*
 * FyyTruetune AI — Spotify Basic Pitch (Apache-2.0) + TensorFlow.js.
 * Entire model runs locally in the browser; source audio is never uploaded.
 * Input: mono Float32Array at 22,050 Hz.
 */
import * as tf from '@tensorflow/tfjs';
import { BasicPitch, outputToNotesPoly, noteFramesToTime } from '@spotify/basic-pitch';

const SAMPLE_RATE = 22050;
const HOP = 256;
const WINDOW = SAMPLE_RATE * 2 - HOP;
const OVERLAP_FRAMES = 30;
const OVERLAP_HALF = Math.floor(OVERLAP_FRAMES / 2);
const WINDOW_HOP = WINDOW - OVERLAP_FRAMES * HOP;
const OUTPUT_NAMES = ['Identity_1', 'Identity_2', 'Identity'];
let modelPromise;
let cpuFallbackActive=false;

function isWebGLShaderError(error){
  const message=String(error?.message||error||'').toLowerCase();
  return /shader|webgl|fragment|gl[_ ]error/.test(message);
}

async function switchToCpu(model){
  try{model?.graph?.dispose();}catch{}
  modelPromise=null;
  await tf.setBackend('cpu');
  await tf.ready();
  if(tf.getBackend()!=='cpu') throw new Error('Backend CPU TensorFlow.js tidak tersedia.');
  cpuFallbackActive=true;
  return getModel();
}

async function getModel(){
  if(!modelPromise){
    modelPromise = (async()=>{
      const model = new BasicPitch(new URL('model/model.json', document.baseURI).href);
      model.graph = await model.model;
      return model;
    })();
  }
  return modelPromise;
}

function unwrap(tensor){
  const sliced = tensor.slice([0, OVERLAP_HALF, 0], [-1, tensor.shape[1] - OVERLAP_FRAMES, -1]);
  const shape = sliced.shape;
  const flat = sliced.reshape([shape[0] * shape[1], shape[2]]);
  sliced.dispose();
  return flat;
}

function prepareInput(samples){
  let padding, audio, padded, framed;
  try{
    padding=tf.zeros([OVERLAP_HALF*HOP],'float32');
    audio=tf.tensor1d(samples,'float32');
    padded=tf.concat1d([padding,audio]);
    framed=tf.signal.frame(padded,WINDOW,WINDOW_HOP,true,0);
    return tf.expandDims(framed,-1);
  }finally{
    [padding,audio,padded,framed].forEach(t=>{if(t)t.dispose();});
  }
}

// Stream Basic Pitch's overlapping two-second inference windows and dispose
// intermediate tensors as we go, keeping long-song browser memory bounded.
async function inferChunk(model, samples, onProgress){
  const input=prepareInput(samples);
  const sampleCount=samples.length;
  const expectedFrames = Math.floor(sampleCount * (Math.floor(SAMPLE_RATE / HOP) / SAMPLE_RATE));
  let emittedFrames = 0;
  const frames = [];
  const onsets = [];
  try{
    for(let i=0; i<input.shape[0]; i++){
      const batch = tf.slice(input, [i,0,0], [1,-1,-1]);
      let outputs;
      let frameTensor, onsetTensor, contourTensor;
      try{
        outputs = await model.graph.execute(batch, OUTPUT_NAMES);
        frameTensor = unwrap(outputs[0]);
        onsetTensor = unwrap(outputs[1]);
        contourTensor = unwrap(outputs[2]);
        const remaining = Math.max(0, expectedFrames - emittedFrames);
        const count = Math.min(frameTensor.shape[0], remaining);
        if(count > 0){
          const f = count === frameTensor.shape[0] ? frameTensor : frameTensor.slice([0,0],[count,-1]);
          const o = count === onsetTensor.shape[0] ? onsetTensor : onsetTensor.slice([0,0],[count,-1]);
          // Contours are not needed for note events; Basic Pitch exposes them
          // for optional pitch-bend estimation, so avoid retaining them here.
          frames.push(...await f.array());
          onsets.push(...await o.array());
          if(f !== frameTensor) f.dispose();
          if(o !== onsetTensor) o.dispose();
          emittedFrames += count;
        }
      }finally{
        batch.dispose();
        if(Array.isArray(outputs)) outputs.forEach(t=>t.dispose());
        if(frameTensor) frameTensor.dispose();
        if(onsetTensor) onsetTensor.dispose();
        if(contourTensor) contourTensor.dispose();
      }
      if(onProgress) onProgress((i+1)/input.shape[0]);
      // Give the browser a chance to paint progress and handle input.
      if(i % 3 === 2) await new Promise(resolve=>setTimeout(resolve,0));
    }
  }finally{
    input.dispose();
  }
  // In a dense mixed song, avoid the melodia fallback: it invents extra
  // residual-pitch notes without a confident onset. A shorter tail tolerance
  // also prevents model activation decay from making MIDI notes needlessly long.
  return outputToNotesPoly(frames, onsets, 0.5, 0.3, 5, true, null, null, false, 6);
}

window.FyyAI = {
  async transcribe(samples, onProgress=()=>{}){
    let model = await getModel();
    const chunkSeconds = 44;
    const overlapSeconds = 2;
    const stepSeconds = chunkSeconds - overlapSeconds;
    const chunks = Math.max(1, Math.ceil(Math.max(0, samples.length / SAMPLE_RATE - overlapSeconds) / stepSeconds));
    const allNotes = [];
    for(let index=0; index<chunks; index++){
      const offset = index * stepSeconds;
      const from = Math.floor(offset * SAMPLE_RATE);
      const to = Math.min(samples.length, Math.floor((offset + chunkSeconds) * SAMPLE_RATE));
      const segment = samples.subarray(from, to);
      let raw;
      try{
        raw=await inferChunk(model,segment,p=>onProgress((index+p)/chunks));
      }catch(error){
        if(cpuFallbackActive||!isWebGLShaderError(error)) throw error;
        onProgress(index/chunks,'WebGL gagal mengompilasi shader — beralih ke CPU, mohon tunggu…');
        model=await switchToCpu(model);
        raw=await inferChunk(model,segment,p=>onProgress((index+p)/chunks));
      }
      const timed = noteFramesToTime(raw);
      const coreStart = index === 0 ? 0 : offset + overlapSeconds/2;
      const coreEnd = index === chunks-1 ? samples.length/SAMPLE_RATE : offset + chunkSeconds - overlapSeconds/2;
      for(const note of timed){
        const start = note.startTimeSeconds + offset;
        if(start < coreStart || start >= coreEnd) continue;
        allNotes.push({
          midi: note.pitchMidi,
          start: Math.max(0, start),
          dur: Math.max(0.07, note.durationSeconds),
          amp: note.amplitude || 0.5,
        });
      }
    }
    allNotes.sort((a,b)=>a.start-b.start || a.midi-b.midi);
    onProgress(1);
    return allNotes;
  }
};
