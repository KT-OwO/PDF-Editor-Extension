import type { MetadataPatch, PdfObject, PdfOperation } from '../domain/models';
import type { EditorLocale } from './locale';

export interface TextPlacement {
  pageIndex: number;
  x: number;
  y: number;
  rotation: number;
}

export type HostMessage =
  | { type: 'initialize'; data: ArrayBuffer; uri: string; config: EditorConfig }
  | { type: 'previewPending'; revision: number; dirty: boolean }
  | { type: 'preview'; revision: number; data: ArrayBuffer; original?: ArrayBuffer; sourcePages?: Array<number | null>; objects: PdfObject[]; removedIds: string[] }
  | { type: 'command'; command: string; payload?: unknown }
  | { type: 'textInputResult'; placement: TextPlacement; text?: string }
  | { type: 'error'; message: string };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'edit'; label: string; operations: PdfOperation[] }
  | { type: 'save' }
  | { type: 'saveAs' }
  | { type: 'selectPdfToInsert' }
  | { type: 'inputObjectText'; placement: TextPlacement }
  | { type: 'exportPages'; pages: number[] }
  | { type: 'metadata'; patch: MetadataPatch }
  | { type: 'hostCommand'; command: 'undo' | 'redo' }
  | { type: 'alert'; level: 'info' | 'warning' | 'error'; message: string };

export interface EditorConfig {
  defaultZoom: number;
  renderQuality: number;
  showThumbnails: boolean;
  locale: EditorLocale;
  workerUri: string;
}
