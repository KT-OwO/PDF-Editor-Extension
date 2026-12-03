import { describe, expect, it } from 'vitest';
import { clamp, moveSegmentEndpoint, pdfToScreen, resizeAnchoredText, resizeFromCorner, screenToPdf } from '../src/domain/geometry';

describe('coordinate conversion', () => {
  it('round trips between PDF and screen coordinates', () => {
    const page = { width: 600, height: 800 }; const source = { x: 42, y: 713 };
    expect(screenToPdf(pdfToScreen(source, page, 1.75), page, 1.75)).toEqual(source);
  });

  it('clamps values', () => { expect(clamp(-1, 0, 10)).toBe(0); expect(clamp(12, 0, 10)).toBe(10); });
});

describe('shape corner resizing', () => {
  const bounds = { x: 10, y: 20, width: 40, height: 30 };

  it.each([
    { minX: true, minY: true },
    { minX: true, minY: false },
    { minX: false, minY: true },
    { minX: false, minY: false },
  ])('moves the selected corner while fixing its opposite ($minX, $minY)', corner => {
    const result = resizeFromCorner(bounds, corner, { x: 5, y: 7 });
    expect(result).toEqual({
      x: corner.minX ? 15 : 10,
      y: corner.minY ? 27 : 20,
      width: corner.minX ? 35 : 45,
      height: corner.minY ? 23 : 37,
    });
  });

  it('keeps the opposite corner fixed when the shape reaches its minimum size', () => {
    expect(resizeFromCorner(bounds, { minX: true, minY: true }, { x: 100, y: 100 }))
      .toEqual({ x: 46, y: 46, width: 4, height: 4 });
  });
});

describe('line and arrow endpoint dragging', () => {
  const segment = { x: 10, y: 20, width: 40, height: 10 };

  it('moves the start while keeping the end fixed', () => {
    const result = moveSegmentEndpoint(segment, 'start', { x: 20, y: 10 });
    expect(result).toEqual({ x: 30, y: 30, width: 20, height: 0 });
    expect({ x: result.x + result.width, y: result.y + result.height }).toEqual({ x: 50, y: 30 });
  });

  it('moves the end across the start to reverse direction', () => {
    expect(moveSegmentEndpoint(segment, 'end', { x: -60, y: -10 }))
      .toEqual({ x: 10, y: 20, width: -20, height: 0 });
  });

  it('keeps the handles distinct when moved to the same point', () => {
    expect(moveSegmentEndpoint(segment, 'end', { x: -40, y: -10 })).toEqual(segment);
  });
});

describe('top-left text frame resizing', () => {
  const frame = { x: 30, y: 140, width: 40, height: 14 };

  it.each([
    { rotation: 0, x: 12, y: -5 },
    { rotation: 90, x: 5, y: 12 },
    { rotation: 180, x: -12, y: 5 },
    { rotation: 270, x: -5, y: -12 },
  ])('keeps the anchor fixed when the page is rotated $rotation degrees', ({ rotation, x, y }) => {
    const resized = { ...frame, ...resizeAnchoredText(frame, rotation, { x, y }) };
    expect(resized.x).toBe(frame.x);
    expect(resized.y).toBe(frame.y);
    expect(resized.width).toBeCloseTo(52);
    expect(resized.height).toBeCloseTo(19);
  });
});
