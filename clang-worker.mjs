/*
 * clang-in-browser: compile and run C and C++ in a browser Web Worker with Clang/LLD 21 compiled to
 * WebAssembly (YoWASP). The program is compiled to wasm32-wasi in memory and run with a minimal WASI
 * host (stdin, stdout, stderr, clocks, randomness; no file system, no network). The toolchain
 * (~23 MB compressed) is downloaded from jsDelivr on the first run and kept for later runs. The page
 * should terminate the worker on a timeout or when the user presses Stop.
 *
 * Protocol: page → { type: 'run', code, stdin?, tests?: string[], language: 'c' | 'cpp', standard?: 'c89' | … | 'c23' (C only) }
 *           worker → status/output messages, then one done message per test with its runIndex and completion flag
 *
 * https://github.com/devtoolry/clang-in-browser (MIT). Live: https://devtoolry.com/compilers/cpp
 */

import { createWasi } from './wasi-host.mjs';

// The YoWASP build of Clang/LLD. scripts/build-assets.mjs builds the precompiled header for this exact version.
const CLANG_BASE = 'https://cdn.jsdelivr.net/npm/@yowasp/clang@21.1.4-3/';
const MAX_OUTPUT_CHARS = 200000;

const LANGUAGES = {
  c: { driver: 'clang', file: 'main.c', flags: ['-std=c17', '-O2', '-Wall'], libs: ['-lm'] },
  cpp: { driver: 'clang++', file: 'main.cpp', flags: ['-std=c++20', '-O2', '-Wall'], libs: ['eh.o'] },
};
const C_STANDARDS = new Set(['c89', 'c99', 'c11', 'c17', 'c23']);

/** Compiler flags for a run; C may pick its language standard, anything unknown falls back to C17. */
function flagsFor(language, standard) {
  const { flags } = LANGUAGES[language];
  if (language !== 'c' || !C_STANDARDS.has(standard)) return flags;
  return [`-std=${standard}`, ...flags.slice(1)];
}

const ASSETS = new URL('../assets/', import.meta.url);

let toolchain = null;
let runtime = null;
let written = 0;
let reported = 0;

function emit(stream, text, runIndex) {
  if (!text || written > MAX_OUTPUT_CHARS) return;
  written += text.length;
  if (written > MAX_OUTPUT_CHARS) text = `\n[Output truncated after ${MAX_OUTPUT_CHARS} characters]\n`;
  self.postMessage({ type: 'output', stream, text, ...(Number.isInteger(runIndex) && { runIndex }) });
}

// The first run downloads the toolchain (~23 MB compressed); report it in quarters.
function progress({ totalLength, doneLength }) {
  const quarter = Math.floor((4 * doneLength) / totalLength);
  if (quarter > reported && quarter < 4) emit('system', `Downloaded ${quarter * 25}%…\n`);
  reported = Math.max(reported, quarter);
}

/**
 * Compiler output arrives a few bytes at a time, each followed by a flush (null); forward it a line
 * at a time instead of posting a message per fragment (or collect it in `buffer`). `end()` sends what is left.
 */
function lineBuffered(stream, buffer) {
  const decoder = new TextDecoder();
  const send = (text) => (buffer ? text && buffer.push([stream, text]) : emit(stream, text));
  let pending = '';
  const write = (bytes) => {
    if (!bytes) return;
    pending += decoder.decode(bytes, { stream: true });
    const end = pending.lastIndexOf('\n') + 1;
    if (end > 0) {
      send(pending.slice(0, end));
      pending = pending.slice(end);
    }
  };
  write.end = () => send(pending + decoder.decode());
  return write;
}

/** Runs a Clang driver; with `buffer`, diagnostics are collected and returned instead of shown. */
async function clang(driver, args, files, buffer) {
  const stdout = lineBuffered('system', buffer);
  const stderr = lineBuffered('stderr', buffer);
  try {
    return await toolchain.commands[driver](args, files, { stdout, stderr, decodeASCII: false, fetchProgress: progress });
  } catch (error) {
    if (error instanceof toolchain.Exit) return null;
    throw error;
  } finally {
    stdout.end();
    stderr.end();
  }
}

async function fetchBytes(name) {
  const response = await fetch(new URL(name, ASSETS));
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

/** Builds the small C++ exception runtime once and reuses it for each lesson run. */
async function cppRuntime() {
  if (runtime) return runtime;
  const source = new TextDecoder().decode(await fetchBytes('eh.cpp'));
  const compiled = await clang('clang++', ['-std=c++20', '-O2', '-c', 'eh.cpp', '-o', 'eh.o'], { 'eh.cpp': source });
  if (!compiled?.['eh.o']) throw new Error('Could not prepare the C++ runtime.');
  runtime = { 'eh.o': compiled['eh.o'] };
  return runtime;
}

/** Returns the wasm32-wasi binary, or null when compilation failed (diagnostics are already shown). */
async function compile(language, code, flags) {
  const { driver, file, libs } = LANGUAGES[language];
  const files = { [file]: code };
  if (language === 'cpp') Object.assign(files, await cppRuntime());
  // commands[driver] adds the driver name itself.
  const args = [...flags, '-fno-color-diagnostics', file, ...libs, '-o', 'main.wasm'];
  const output = await clang(driver, args, files);
  return output?.['main.wasm'] ?? null;
}

self.onmessage = async (event) => {
  const data = event.data || {};
  if (data.type !== 'run') return;
  written = 0;
  try {
    const language = data.language === 'c' ? 'c' : 'cpp';
    const flags = flagsFor(language, data.standard);
    const inputs = Array.isArray(data.tests) && data.tests.length
      ? data.tests.slice(0, 10).map((input) => String(input ?? ''))
      : [String(data.stdin || '')];
    // Compilation is not part of the program's time limit.
    self.postMessage({ type: 'status', status: 'busy' });
    if (!toolchain) {
      self.postMessage({ type: 'status', status: 'loading' });
      toolchain = await import(`${CLANG_BASE}gen/bundle.js`);
    }
    emit('system', `Compiling ${LANGUAGES[language].file} with Clang 21 (${flags.join(' ')})…\n`);
    const binary = await compile(language, String(data.code), flags);
    if (!binary) {
      emit('system', 'Compilation failed.\n');
      self.postMessage({ type: 'done', exitCode: 1, compileError: true, complete: true });
      return;
    }
    let program;
    try {
      program = await WebAssembly.compile(binary);
    } catch (error) {
      emit('stderr', `${error.message || String(error)}\n`);
      self.postMessage({ type: 'done', exitCode: 1, compileError: true, complete: true });
      return;
    }
    for (let runIndex = 0; runIndex < inputs.length; runIndex += 1) {
      let exitCode = 0;
      self.postMessage({ type: 'status', status: 'running', runIndex });
      try {
        const wasi = createWasi({
          args: ['main'],
          stdin: new TextEncoder().encode(inputs[runIndex]),
          write: (fd, text) => emit(fd === 2 ? 'stderr' : 'stdout', text, runIndex),
        });
        const instance = await WebAssembly.instantiate(program, wasi.imports);
        exitCode = wasi.start(instance);
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        if (error instanceof WebAssembly.RuntimeError) {
          exitCode = message.includes('unreachable') ? 134 : 139;
          emit('stderr', exitCode === 134 ? 'Program aborted.\n' : `Runtime error: ${message}\n`, runIndex);
        } else {
          exitCode = 1;
          emit('stderr', `${message}\n`, runIndex);
        }
      }
      self.postMessage({ type: 'done', exitCode, runIndex, complete: runIndex === inputs.length - 1 });
    }
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    emit('stderr', `${message}\n`);
    self.postMessage({ type: 'done', exitCode: 1, compileError: true, complete: true });
  }
};
