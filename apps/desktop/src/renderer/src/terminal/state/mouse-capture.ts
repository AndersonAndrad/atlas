/**
 * Mouse capture by programs running in a terminal (PLAN-084).
 *
 * TUIs and AI CLIs turn on mouse tracking (DECSET 9/1000/1002/1003). While it is on, xterm.js
 * sends clicks and drags to the program instead of selecting text, which looks as if the mouse
 * stopped working. These helpers recognize those requests and undo them in one view.
 */

/** DEC private modes that make the terminal report mouse events to the program. */
export const MOUSE_TRACKING_MODES: ReadonlySet<number> = new Set([9, 1000, 1001, 1002, 1003]);

/**
 * Turns mouse tracking off in the view it is written to. It is never sent to the program, which
 * may still believe it owns the mouse; it just stops receiving reports. Encoding modes
 * (1005/1006/1015) are left alone: they only matter while tracking is on.
 */
export const MOUSE_RELEASE_SEQUENCE = [...MOUSE_TRACKING_MODES]
  .map((mode) => `\x1b[?${mode}l`)
  .join('');

/**
 * What a `CSI ? Pm h` (DEC private mode set) asks for, as xterm's parser hands its parameters
 * (a number, or an array for sub-parameters):
 * - `none`: no mouse tracking mode;
 * - `mouse-only`: only mouse tracking modes, so the whole request can be dropped;
 * - `mixed`: mouse tracking with other modes, which must still apply.
 */
export type MouseModeRequest = 'none' | 'mouse-only' | 'mixed';

export function mouseModeRequest(
  params: readonly (number | readonly number[])[],
): MouseModeRequest {
  let mouse = 0;
  for (const param of params) {
    const mode = typeof param === 'number' ? param : param[0];
    if (mode !== undefined && MOUSE_TRACKING_MODES.has(mode)) mouse++;
  }
  if (mouse === 0) return 'none';
  return mouse === params.length ? 'mouse-only' : 'mixed';
}
