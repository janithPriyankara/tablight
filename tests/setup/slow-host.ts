// Waits sized for a slow, shared CI host running the suite under coverage instrumentation. A wait polls until its
// condition holds, so a longer limit never weakens an assertion: it only changes how long a real failure takes to report.
// Defaults were 1 s, which a busy host overruns on whichever tests land on a bad moment (PR-6 builds #3 and #4).
import { configure } from '@testing-library/preact';
import { vi } from 'vitest';
const WAIT_MS = 10_000;
configure({ asyncUtilTimeout: WAIT_MS }); // Testing Library's waitFor and findBy*
const waitFor = vi.waitFor.bind(vi);
vi.waitFor = ((callback, options) =>
  waitFor(callback, typeof options === 'number' ? options : { timeout: WAIT_MS, ...options })) as typeof vi.waitFor;
