export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
export type SegmentEndpoint = 'start' | 'end';
export interface ResizeCorner { minX: boolean; minY: boolean }
type Segment = Point & Size;

export function resizeFromCorner(bounds: Point & Size, corner: ResizeCorner, delta: Point): Point & Size {
  const width = Math.max(4, bounds.width + (corner.minX ? -delta.x : delta.x));
  const height = Math.max(4, bounds.height + (corner.minY ? -delta.y : delta.y));
  return {
    x: corner.minX ? bounds.x + bounds.width - width : bounds.x,
    y: corner.minY ? bounds.y + bounds.height - height : bounds.y,
    width,
    height,
  };
}

export function resizeAnchoredText(bounds: Size, rotation: number, delta: Point): Size {
  const radians = rotation * Math.PI / 180;
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return {
    width: Math.max(4, bounds.width + delta.x * cos + delta.y * sin),
    height: Math.max(4, bounds.height + delta.x * sin - delta.y * cos),
  };
}

export function moveSegmentEndpoint(segment: Segment, endpoint: SegmentEndpoint, delta: Point): Segment {
  const movingStart = endpoint === 'start';
  const width = segment.width + (movingStart ? -delta.x : delta.x);
  const height = segment.height + (movingStart ? -delta.y : delta.y);
  if (Math.hypot(width, height) < 1) return segment;
  return {
    x: segment.x + (movingStart ? delta.x : 0),
    y: segment.y + (movingStart ? delta.y : 0),
    width,
    height,
  };
}

export function screenToPdf(point: Point, page: Size, scale: number): Point {
  return { x: point.x / scale, y: page.height - point.y / scale };
}

export function pdfToScreen(point: Point, page: Size, scale: number): Point {
  return { x: point.x * scale, y: (page.height - point.y) * scale };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
