import { expect, it } from 'vitest';
import { linearTicks } from '../src/ui/charts/LineChart';

it('a chart has ticks, and not without end, for values that differ only in rounding', () => {
  expect(linearTicks(30000, 30000 + 4e-12, 5)).toEqual([30000]);
  expect(linearTicks(0, 0, 5)).toEqual([0]);
  expect(linearTicks(0, 1, 5)).toHaveLength(6);
  expect(linearTicks(-20, 20, 4)).toEqual([-20, -10, 0, 10, 20]);
});
