// How a sketch is compiled. Shared by the browser worker and the tests.
export const SKETCH = 'sketch.cpp';
export const CLANG_ARGS = ['-std=c++20', '-I.', '-O2', '-Wall', '-Wno-missing-braces', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-fno-color-diagnostics', '-mexec-model=reactor',
  SKETCH, 'runtime.cpp', '-o', 'sketch.wasm'];

/**
 * Wrap a sketch in its own namespace, so it may define names that drone.h also uses (PID, dt, limit...): the sketch's own version wins.
 * #include lines move out in front. #line keeps error messages on the line you typed.
 */
export function prepare(code) {
  const lines = code.replace(/\r/g, '').split('\n'), top = [];
  lines.forEach((l, i) => { if (/^\s*#\s*include\b/.test(l)) { top.push(`#line ${i + 1} "${SKETCH}"`, l); lines[i] = ''; } });
  return ['#include "drone.h"', ...top, 'namespace sketch { void setup(); void loop(); }', 'namespace sketch {', `#line 1 "${SKETCH}"`, ...lines, '}', ''].join('\n');
}
