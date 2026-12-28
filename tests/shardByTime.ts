import { BaseSequencer, type TestSpecification } from 'vitest/node';

// Seconds the slow files take in CI, to the nearest ten. Rough is enough, and a file that is not
// here still runs: it only counts as OTHER, so the shards come out less even. To bring them up to
// date, read the time vitest prints next to each file in the CI log.
const SECONDS: Record<string, number> = {
  'wasm.test.ts': 280,
  'quickCalibration.test.ts': 180,
  'diesel.test.ts': 150,
  'ecu.test.ts': 150,
  'quick.test.ts': 140,
  'simpleGrid.test.ts': 130,
  'turbo.test.ts': 120,
  'calibrationSettles.test.ts': 120,
  'turboThreshold.test.ts': 110,
  'wallTemperature.test.ts': 110,
  'presets.test.ts': 90,
  'compressor.test.ts': 80,
  'simpleExperiments.test.ts': 80,
  'calibrate.test.ts': 70,
  'drive.test.ts': 70,
  'emissions.test.ts': 60,
  'shippedCalibrations.test.ts': 60,
  'cycle.test.ts': 50,
  'calibrationHolds.test.ts': 40,
  'runnerWaves.test.ts': 40,
  'waveLab.test.ts': 40,
  'balance.test.ts': 30,
};
const OTHER = 10;

const seconds = (file: TestSpecification) => SECONDS[file.moduleId.split('/').pop()!] ?? OTHER;

/**
 * Splits the files of `--shard` by time. vitest gives each shard the same number of files, picked by
 * a hash of their paths, which can put most of the slow ones on one machine.
 */
export class ShardByTime extends BaseSequencer {
  async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const shards = Array.from({ length: count }, () => ({ total: 0, files: [] as TestSpecification[] }));
    // Slowest first, each to the shard with the least so far. Each machine works this out on its
    // own, so ties go by path: all of them must get the same answer, or a file would be left out.
    const sorted = [...files].sort((a, b) => seconds(b) - seconds(a) || (a.moduleId < b.moduleId ? -1 : 1));
    for (const file of sorted) {
      const least = shards.reduce((a, b) => (b.total < a.total ? b : a));
      least.files.push(file);
      least.total += seconds(file);
    }
    return shards[index - 1].files;
  }
}
