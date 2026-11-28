// Solving, off the main thread: runs a solve.js run in slices of about SLICE
// ms, reporting the layout as it improves and listening between slices.
//
// Messages in:  {type:'solve', jobId, input, stages, seed, start} | {type:'stop'} | {type:'pause'} | {type:'resume'}
// Messages out: {type:'progress', jobId, snap} (at most every REPORT ms)
//               {type:'done', jobId, snap, extras, stopped} | {type:'error', jobId, message}

import { createRun } from './solve.js';

const SLICE = 40, REPORT = 250;
let job = null;

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'stop') { if (job) job.stopFlag = true; if (job && job.paused) { job.paused = false; loop(); } return; }
  if (msg.type === 'pause') { if (job) job.paused = true; return; }
  if (msg.type === 'resume') { if (job && job.paused) { job.paused = false; loop(); } return; }
  if (msg.type !== 'solve') return;
  try {
    const run = createRun(msg.input, msg.stages, msg.seed, msg.start);
    job = { id: msg.jobId, run, stopFlag: false, paused: false, last: 0 };
    if (run.dropped.length) self.postMessage({ type: 'note', jobId: msg.jobId, text: `${run.dropped.length} placements no longer fit and were left out` });
    loop();
  } catch (err) {
    self.postMessage({ type: 'error', jobId: msg.jobId, message: String((err && err.message) || err), stack: err && err.stack });
  }
};

function loop() {
  const j = job;
  if (!j || j.paused) return;
  try {
    let more = !j.stopFlag && j.run.step(SLICE);
    if (j.stopFlag) { j.run.stop(); more = false; }
    const now = Date.now();
    if (more) {
      if (now - j.last >= REPORT) { j.last = now; self.postMessage({ type: 'progress', jobId: j.id, snap: j.run.snapshot() }); }
      setTimeout(loop, 0);   // lets stop / pause messages in
      return;
    }
    const extras = j.run.extras();
    self.postMessage({ type: 'done', jobId: j.id, snap: j.run.snapshot(), extras, stopped: j.stopFlag }, [extras.render.buffer, extras.target.buffer, extras.err.buffer]);
    job = null;
  } catch (err) {
    self.postMessage({ type: 'error', jobId: j.id, message: String((err && err.message) || err), stack: err && err.stack });
    job = null;
  }
}
