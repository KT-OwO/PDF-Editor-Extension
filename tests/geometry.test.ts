import { describe, expect, it } from 'vitest';
import { clamp, pdfToScreen, screenToPdf } from '../src/domain/geometry';

describe('coordinate conversion', () => {
  it('round trips between PDF and screen coordinates', () => {
    const page = { width: 600, height: 800 }; const source = { x: 42, y: 713 };
    expect(screenToPdf(pdfToScreen(source, page, 1.75), page, 1.75)).toEqual(source);
  });

  it('clamps values', () => { expect(clamp(-1, 0, 10)).toBe(0); expect(clamp(12, 0, 10)).toBe(10); });
});
