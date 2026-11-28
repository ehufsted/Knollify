// Inventory photos, off the main thread: a thin wrapper around src/photo.js.
//
// Messages in:  {type:'photo', jobId, rgba, photo, keep} | {type:'markers', jobId, rgba}
// Messages out: {type:'photo', jobId, result} | {type:'markers', jobId, result} | {type:'error', jobId, message}

import { processPhoto } from './photo.js';
import { detectMarkers } from './core/markers.js';

self.onmessage = (ev) => {
  const msg = ev.data;
  try {
    if (msg.type === 'markers') {
      self.postMessage({ type: 'markers', jobId: msg.jobId, result: detectMarkers(msg.rgba) });
      return;
    }
    if (msg.type !== 'photo') return;
    const t0 = performance.now();
    const r = processPhoto(msg.rgba, msg.photo, msg.keep || null);
    const transfer = [r.rect.data.buffer];
    for (const it of r.items) transfer.push(it.mask.buffer, it.rgba.buffer);
    self.postMessage({ type: 'photo', jobId: msg.jobId, result: { ...r, ms: performance.now() - t0 } }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', jobId: msg.jobId, message: String((err && err.message) || err), stack: err && err.stack });
  }
};
