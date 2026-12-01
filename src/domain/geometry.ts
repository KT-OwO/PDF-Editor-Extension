export interface Size { width: number; height: number }
export interface Point { x: number; y: number }

export function screenToPdf(point: Point, page: Size, scale: number): Point {
  return { x: point.x / scale, y: page.height - point.y / scale };
}

export function pdfToScreen(point: Point, page: Size, scale: number): Point {
  return { x: point.x * scale, y: (page.height - point.y) * scale };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
