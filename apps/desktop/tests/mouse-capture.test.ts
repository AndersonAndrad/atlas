import { describe, expect, it } from 'vitest';
import {
  MOUSE_RELEASE_SEQUENCE,
  MOUSE_TRACKING_MODES,
  mouseModeRequest,
} from '../src/renderer/src/terminal/state/mouse-capture';

describe('mouseModeRequest (PLAN-084)', () => {
  it('recognizes requests that only turn on mouse tracking', () => {
    for (const mode of MOUSE_TRACKING_MODES) expect(mouseModeRequest([mode])).toBe('mouse-only');
    expect(mouseModeRequest([1000, 1002])).toBe('mouse-only');
  });

  it('ignores requests without mouse tracking, encodings included', () => {
    expect(mouseModeRequest([])).toBe('none');
    expect(mouseModeRequest([25])).toBe('none');
    expect(mouseModeRequest([1049, 2004])).toBe('none');
    // SGR and UTF-8 encodings only change the report format.
    expect(mouseModeRequest([1006])).toBe('none');
    expect(mouseModeRequest([1005, 1015])).toBe('none');
  });

  it('flags requests that mix mouse tracking with other modes', () => {
    expect(mouseModeRequest([1000, 1006])).toBe('mixed');
    expect(mouseModeRequest([1049, 1003])).toBe('mixed');
  });

  it('reads the mode from sub-parameters and tolerates empty ones', () => {
    expect(mouseModeRequest([[1002, 1]])).toBe('mouse-only');
    expect(mouseModeRequest([[1002], 25])).toBe('mixed');
    expect(mouseModeRequest([[]])).toBe('none');
  });
});

describe('MOUSE_RELEASE_SEQUENCE', () => {
  it('resets every tracking mode and nothing else', () => {
    const parts = MOUSE_RELEASE_SEQUENCE.split('\x1b[?').slice(1);
    expect(MOUSE_RELEASE_SEQUENCE.startsWith('\x1b[?')).toBe(true);
    expect(parts.every((part) => /^\d+l$/.test(part))).toBe(true);
    expect(new Set(parts.map((part) => Number.parseInt(part, 10)))).toEqual(
      new Set(MOUSE_TRACKING_MODES),
    );
  });
});
