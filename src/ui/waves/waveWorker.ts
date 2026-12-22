import { loadWaveLab } from './waveLab';
import wasmUrl from './wave_lab.wasm?url';

/** Runs the one-dimensional cylinder off the page's thread: figures in, EngineRun (or null) out. */
self.onmessage = async (e: MessageEvent<number[]>) => {
  try {
    const lab = await loadWaveLab(fetch(wasmUrl));
    self.postMessage({ run: lab.engine(e.data) });
  } catch {
    self.postMessage({ run: null });
  }
};
