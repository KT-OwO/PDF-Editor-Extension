export type PdfObjectType = 'text' | 'image' | 'rectangle' | 'ellipse' | 'line' | 'arrow' | 'freehand' | 'highlight' | 'underline' | 'strikeout' | 'comment';

export interface PdfObject {
  id: string;
  pageIndex: number;
  type: PdfObjectType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  editable: boolean;
  originalBounds?: { x: number; y: number; width: number; height: number };
  source?: 'existing' | 'added';
  text?: string;
  fontFamily?: string;
  fontSize?: number;
  textBaselineOffset?: number;
  textTopLeft?: boolean;
  color?: string;
  fillColor?: string;
  strokeColor?: string;
  strokeWidth?: number;
  characterSpacing?: number;
  dataUrl?: string;
  points?: Array<{ x: number; y: number }>;
  zIndex?: number;
}

export interface MetadataPatch { title?: string; author?: string; subject?: string; keywords?: string; creator?: string }

export type PdfOperation =
  | { kind: 'addObject'; object: PdfObject; centerOnPage?: boolean; fitText?: boolean }
  | { kind: 'updateObject'; id: string; pageIndex: number; patch: Partial<PdfObject>; fitText?: boolean }
  | { kind: 'removeObject'; id: string; pageIndex: number; object?: PdfObject }
  | { kind: 'addPage'; index: number; width?: number; height?: number }
  | { kind: 'removePage'; index: number }
  | { kind: 'movePage'; from: number; to: number }
  | { kind: 'rotatePage'; index: number; angle: number }
  | { kind: 'duplicatePage'; index: number }
  | { kind: 'resizePage'; index: number; width: number; height: number }
  | { kind: 'cropPage'; index: number; x: number; y: number; width: number; height: number }
  | { kind: 'insertPdf'; index: number; data: string; pages?: number[] }
  | { kind: 'metadata'; patch: MetadataPatch }
  | { kind: 'formValue'; name: string; value: string | boolean }
  | { kind: 'flattenForms' };

export interface EditorState { operations: PdfOperation[]; revision: number }
