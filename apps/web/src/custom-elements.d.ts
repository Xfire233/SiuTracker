/* eslint-disable @typescript-eslint/no-explicit-any */
declare namespace svelteHTML {
  interface HTMLAttributes<_T extends EventTarget = any> {
    slot?: string;
  }

  interface IntrinsicElements {
    [elemName: `m3e-${string}`]: Record<string, any>;
  }
}
