// SPDX-License-Identifier: GPL-3.0-or-later
import { share, STEP, LOOKS, type Shared } from "./steps";

/** One more processor core for TinyASR: takes parts of every step, on the same memory. */

export interface Thread { code: WebAssembly.Module; memory: WebAssembly.Memory; shared: Shared; stack: number; storage: number }

self.onmessage = ({ data: { code, memory, shared, stack, storage } }: MessageEvent<Thread>) => {
  const engine = new WebAssembly.Instance(code, { env: { memory, now: () => performance.now() / 1000, parallel_for: () => { throw new Error("A step inside a step."); } } }).exports as unknown as {
    __stack_pointer: WebAssembly.Global; __wasm_init_tls: (at: number) => void; tinyasr_web_task: (task: number, context: number, part: number) => void;
  };
  engine.__stack_pointer.value = stack;
  engine.__wasm_init_tls(storage);
  postMessage("ready");
  const { control } = shared;
  for (;;) {
    const seen = Atomics.load(control, STEP);
    share(shared, engine.tinyasr_web_task);
    for (let looks = 0; Atomics.load(control, STEP) === seen; looks++) if (looks > LOOKS) Atomics.wait(control, STEP, seen);
  }
};
