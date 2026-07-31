import { describe, expect, it } from 'vitest';
import { METRICS, heatFor, percentileLabel, percentileOf, metricById, formatMetric } from './codebase-metrics';

// The shading maths, which the tree only ever exercises through rendered rows.
// Percentiles rather than raw values are the whole point: every statistic here is
// heavily right-skewed, so a value ramp would leave nearly everything cold.
describe('percentiles', () => {
  const sorted = [0, 1, 1, 2, 5, 8, 13, 21, 34, 100];

  it('reads the fraction of values at or below one', () => {
    expect(percentileOf(sorted, 0)).toBe(0); // the smallest is exactly the floor
    expect(percentileOf(sorted, 1)).toBeCloseTo(1 / 9, 5); // one value below it
    expect(percentileOf(sorted, 100)).toBe(1); // and the largest, the ceiling
    expect(percentileOf(sorted, 1000)).toBe(1);
    expect(percentileOf([], 5)).toBe(0);
    expect(percentileOf([9], 9)).toBe(0); // one row is not a distribution
  });

  it('heats only the top quarter for a higher-is-interesting statistic', () => {
    expect(heatFor(sorted, 100, 'higher')).toBe(1);
    expect(heatFor(sorted, 34, 'higher')).toBeCloseTo(5 / 9, 5);
    expect(heatFor(sorted, 13, 'higher')).toBe(0);
    expect(heatFor(sorted, 0, 'higher')).toBe(0);
  });

  it('heats the bottom quarter instead when the low end is the interesting one', () => {
    expect(heatFor(sorted, 0, 'lower')).toBe(1);
    expect(heatFor(sorted, 100, 'lower')).toBe(0);
  });

  it('never shades a distribution with no spread', () => {
    expect(heatFor([4, 4, 4, 4], 4, 'higher')).toBe(0);
    expect(heatFor([7], 7, 'higher')).toBe(0);
    expect(heatFor([], 0, 'higher')).toBe(0);
  });

  it('says where a row sits in words', () => {
    expect(percentileLabel(sorted, 100)).toBe('highest here');
    expect(percentileLabel(sorted, 0)).toBe('lowest here');
    expect(percentileLabel(sorted, 8)).toBe('p56 here');
    expect(percentileLabel([3], 3)).toBe('—');
  });
});

describe('the metric catalog', () => {
  it('gives every statistic a direction, so the ramp always has a hot end', () => {
    for (const m of METRICS) expect(['higher', 'lower']).toContain(m.direction);
  });

  it('falls back to the default for an id it no longer knows', () => {
    // Persisted per project, so a removed id must not break the tree.
    expect(metricById('a-metric-we-dropped').id).toBe('code');
    expect(metricById(null).id).toBe('code');
  });

  it('formats compactly enough for a narrow sidebar', () => {
    expect(formatMetric(999, 'count')).toBe('999');
    expect(formatMetric(1234, 'count')).toBe('1.2k');
    expect(formatMetric(12_345, 'count')).toBe('12k');
    expect(formatMetric(1_234_567, 'count')).toBe('1.2M');
    expect(formatMetric(3.7, 'percent')).toBe('3.7%');
    expect(formatMetric(16.7, 'percent')).toBe('17%');
  });
});
