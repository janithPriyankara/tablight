/**
 * How many tabs the @perf test can open on this machine without the kernel killing the browser.
 *
 * The shared 4 GB CI host ran out of memory at 100 tabs ("Target crashed", release main #58) and at the nightly
 * 200 (the OOM killer took Chrome, main #59). So on Linux the test reads the memory that is actually free before
 * it starts and opens as many whole windows of 25 as fit, up to PERF_TABS; a machine with room opens them all.
 * Elsewhere (no /proc/meminfo, e.g. a developer's Mac) it opens PERF_TABS.
 *
 * The figures come from that host, not a laptop: the browser plus the model need about PERF_BASE_MB, and each test
 * tab about PERF_MB_PER_TAB under memory pressure. 100 tabs passed with about 1.15 GB free plus zram (release main
 * #60) and crashed with about 1 GB free and no zram, which these figures reproduce (tests/unit/perf-tabs.test.ts).
 */
import { readFileSync } from 'node:fs';

export const PERF_BASE_MB = 600;
export const PERF_MB_PER_TAB = 12;
const WINDOW = 25;

/**
 * MB the browser can use: MemAvailable plus half of the free zram swap (zram is RAM, compressed about 4x, so
 * swapping into it is cheap; half leaves room for the compressed pages themselves). Disk swap does not count:
 * a browser swapping to disk is as good as crashed. Undefined without MemAvailable.
 */
export function usableMemoryMb(meminfo: string | undefined, swaps: string | undefined): number | undefined {
  const avail = meminfo?.match(/^MemAvailable:\s+(\d+)\s+kB/m);
  if (!avail) return undefined;
  let freeZramKb = 0;
  for (const line of (swaps ?? '').split('\n')) {
    const [name, , size, used] = line.trim().split(/\s+/);
    if (name?.startsWith('/dev/zram')) freeZramKb += Number(size) - Number(used);
  }
  return Math.floor((Number(avail[1]) + freeZramKb / 2) / 1024);
}

/** Whole windows of 25 that fit in usableMb, at least one, at most requested (a multiple of 25). */
export function fitTabs(requested: number, usableMb: number | undefined): number {
  if (usableMb === undefined) return requested;
  const fits = Math.floor((usableMb - PERF_BASE_MB) / PERF_MB_PER_TAB / WINDOW) * WINDOW;
  return Math.min(requested, Math.max(WINDOW, fits));
}

const read = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

/** The tab count for this run, and the memory it was sized from (undefined: not measured). */
export function perfTabs(requested: number): { tabs: number; usableMb: number | undefined } {
  const usableMb = usableMemoryMb(read('/proc/meminfo'), read('/proc/swaps'));
  return { tabs: fitTabs(requested, usableMb), usableMb };
}
