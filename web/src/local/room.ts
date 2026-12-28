export const isWebKit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium/.test(navigator.userAgent);

/** Memory comes in pages of 64 KB. */
const PAGE = 65536;
const LEAST = 512 * 2 ** 20;

/**
 * The speech engine sets room aside for 4 GB each time it starts, whatever it needs. An iPhone has that once, and gives it back late,
 * so the second start failed with "Out of memory". Here it gets as much as it can use, and less when even that is not there.
 */
export function keepRoom(most: number): void {
  if (!isWebKit) return;
  const { Memory } = WebAssembly;
  WebAssembly.Memory = new Proxy(Memory, {
    construct(_, [asked]: [WebAssembly.MemoryDescriptor]) {
      if (!asked.shared || !asked.maximum) return new Memory(asked);
      for (let maximum = Math.min(asked.maximum, most / PAGE); ; maximum /= 2) {
        try {
          return new Memory({ ...asked, maximum });
        } catch (error) {
          if (maximum / 2 < Math.max(asked.initial, LEAST / PAGE)) throw error;
        }
      }
    },
  });
}
