// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Share the parts of a step between threads. A step is over when its parts are done, not when every thread has
 * looked: on a busy computer a thread can be late, and then the others do its parts.
 */

/** The ticket is the number of the step and of its next free part in one, so a late thread can't take a part of another step. */
export interface Shared { control: Int32Array<SharedArrayBuffer>; ticket: BigInt64Array<SharedArrayBuffer> }
type Run = (task: number, context: number, part: number) => void;

export const STEP = 0;
const COUNT = 1, DONE = 2, TASK = 3, CONTEXT = 4;
/** Look so many times before going to sleep, because the next step usually follows at once. */
export const LOOKS = 2000;
const PART = 0xffffffffn;

export const newShared = (): Shared => ({ control: new Int32Array(new SharedArrayBuffer(32)), ticket: new BigInt64Array(new SharedArrayBuffer(8)) });

/** Do parts of the open step until none is free. */
export function share({ control, ticket }: Shared, run: Run): void {
  for (;;) {
    const mine = Atomics.load(ticket, 0);
    const part = Number(mine & PART);
    const count = Atomics.load(control, COUNT), task = Atomics.load(control, TASK), context = Atomics.load(control, CONTEXT);
    if (part >= count) return;
    // Fails if somebody else took this part, or if another step has begun since
    if (Atomics.compareExchange(ticket, 0, mine, mine + 1n) !== mine) continue;
    run(task, context, part);
    if (Atomics.add(control, DONE, 1) + 1 === count) Atomics.notify(control, DONE);
  }
}

/** Do a whole step, with the help of the threads that have time. */
export function doStep(shared: Shared, run: Run, count: number, task: number, context: number): void {
  const { control, ticket } = shared;
  const step = (Atomics.load(control, STEP) + 1) | 0;
  // Closed while the numbers change
  Atomics.store(ticket, 0, BigInt.asIntN(64, (BigInt(step) << 32n) | PART));
  Atomics.store(control, COUNT, count);
  Atomics.store(control, TASK, task);
  Atomics.store(control, CONTEXT, context);
  Atomics.store(control, DONE, 0);
  Atomics.store(ticket, 0, BigInt.asIntN(64, BigInt(step) << 32n));
  Atomics.store(control, STEP, step);
  Atomics.notify(control, STEP);
  share(shared, run);
  for (let looks = 0, done; (done = Atomics.load(control, DONE)) < count; looks++) if (looks > LOOKS) Atomics.wait(control, DONE, done, 1);
}
