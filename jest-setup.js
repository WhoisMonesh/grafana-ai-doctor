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
// unref its ports so Jest workers exit cleanly once tests finish.
if (typeof global.MessageChannel !== 'undefined') {
  const NativeMessageChannel = global.MessageChannel;
  global.MessageChannel = class UnrefedMessageChannel extends NativeMessageChannel {
    constructor() {
      super();
      (this.port1 as unknown as { unref?: () => void }).unref?.();
      (this.port2 as unknown as { unref?: () => void }).unref?.();
    }
  } as typeof MessageChannel;
}
