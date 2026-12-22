// Jest setup provided by Grafana scaffolding
import './.config/jest-setup';

import { TransformStream } from 'node:stream/web';
import { TextDecoder, TextEncoder } from 'util';

if (typeof global.TextEncoder === 'undefined') {
  global.TextEncoder = TextEncoder;
}
if (typeof global.TextDecoder === 'undefined') {
  global.TextDecoder = TextDecoder as typeof global.TextDecoder;
}
if (typeof global.TransformStream === 'undefined') {
  global.TransformStream = TransformStream as unknown as typeof global.TransformStream;
}

// React 19 scheduler allocates a long-lived MessageChannel in jsdom when setImmediate is absent;
// provide an unref-backed setImmediate polyfill so Jest workers exit cleanly without open handles.
if (typeof global.setImmediate === 'undefined') {
  global.setImmediate = ((fn: (...args: unknown[]) => void, ...args: unknown[]) => {
    const timer = setTimeout(fn, 0, ...args);
    if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
      (timer as unknown as { unref: () => void }).unref();
    }
    return timer as unknown as NodeJS.Immediate;
  }) as unknown as typeof setImmediate;
}
if (typeof global.clearImmediate === 'undefined') {
  global.clearImmediate = ((id: NodeJS.Immediate) => {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
  }) as typeof clearImmediate;
}
