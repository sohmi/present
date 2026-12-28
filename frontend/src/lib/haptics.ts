export const TAP_VIBRATION_MS = 10;

/**
 * Very short vibration for a battle tap where the browser supports Vibration
 * API. Unsupported or blocked vibration never interrupts the tap itself.
 */
export function vibrateOnTap(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') {
    return;
  }
  try {
    navigator.vibrate(TAP_VIBRATION_MS);
  } catch {
    // Some browsers expose vibrate but reject it without a user gesture or permission.
  }
}
