import { describe, expect, it } from 'vitest';
import { PERF_BASE_MB, PERF_MB_PER_TAB, fitTabs, usableMemoryMb } from '../e2e/fixtures/perf-tabs';

const meminfo = (availKb: number) => `MemTotal:        3880000 kB\nMemFree:          112000 kB\nMemAvailable:    ${availKb} kB\n`;
const SWAPS_HEADER = 'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n';

describe('usableMemoryMb', () => {
  it('is MemAvailable when there is no zram', () => {
    const swaps = `${SWAPS_HEADER}/swapfile                               file\t\t3984380\t\t401000\t\t-2\n`;
    expect(usableMemoryMb(meminfo(1_024_000), swaps)).toBe(1000);
  });

  it('adds half of the free zram space (it is RAM, compressed)', () => {
    const swaps = `${SWAPS_HEADER}/swapfile file 3984380 401000 -2\n/dev/zram0 partition 1945600 425600 100\n`;
    // free zram 1,520,000 kB = 1484 MB, half = 742 MB
    expect(usableMemoryMb(meminfo(1_024_000), swaps)).toBe(1000 + 742);
  });

  it('is undefined without /proc/meminfo (macOS, Windows)', () => {
    expect(usableMemoryMb(undefined, undefined)).toBeUndefined();
    expect(usableMemoryMb('MemTotal: 1 kB\n', '')).toBeUndefined();
  });
});

describe('fitTabs', () => {
  it('keeps the requested count when the memory is unknown', () => {
    expect(fitTabs(500, undefined)).toBe(500);
  });

  it('keeps the requested count on a machine with room for it', () => {
    expect(fitTabs(500, 16_000)).toBe(500);
  });

  it('opens whole windows of 25 that fit', () => {
    // 600 MB base + 125 tabs × 12 MB = 2100 MB
    expect(PERF_BASE_MB + 125 * PERF_MB_PER_TAB).toBe(2100);
    expect(fitTabs(200, 2100)).toBe(125);
    expect(fitTabs(200, 2099)).toBe(100);
  });

  it('matches the CI host: 100 tabs with zram, 25 when about 1 GB is free without it', () => {
    expect(fitTabs(100, 1150 + 950)).toBe(100); // passed: release main #60
    expect(fitTabs(200, 1150 + 950)).toBe(125); // the nightly 200 was killed by the kernel's OOM killer
    expect(fitTabs(100, 1000)).toBe(25); // "Target crashed" at 100 tabs before zram
  });

  it('never goes below one window', () => {
    expect(fitTabs(100, 300)).toBe(25);
  });
});
