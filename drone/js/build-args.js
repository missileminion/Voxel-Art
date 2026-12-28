// How a sketch is compiled. Shared by the browser worker and the tests.
export const SKETCH = 'sketch.cpp';
export const CLANG_ARGS = ['-std=c++20', '-O2', '-Wall', '-Wno-missing-braces', '-fno-exceptions', '-fno-rtti', '-ffp-contract=off', '-fno-color-diagnostics', '-mexec-model=reactor',
  SKETCH, 'runtime.cpp', '-o', 'sketch.wasm'];
