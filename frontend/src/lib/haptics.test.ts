import { afterEach, describe, expect, it, vi } from 'vitest';

import { TAP_VIBRATION_MS, vibrateOnTap } from './haptics';

describe('vibrateOnTap', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'vibrate');
  });

  it('uses a very short vibration pulse when the browser supports it', () => {
    const vibrate = vi.fn(() => true);
    Object.defineProperty(navigator, 'vibrate', { configurable: true, value: vibrate });

    vibrateOnTap();

    expect(TAP_VIBRATION_MS).toBeLessThanOrEqual(15);
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(vibrate).toHaveBeenCalledWith(TAP_VIBRATION_MS);
  });

  it('does nothing when vibration is unavailable or blocked', () => {
    Reflect.deleteProperty(navigator, 'vibrate');
    expect(() => vibrateOnTap()).not.toThrow();

    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: () => {
        throw new Error('blocked');
      },
    });
    expect(() => vibrateOnTap()).not.toThrow();
  });
});
