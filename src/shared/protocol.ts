import type { MetadataPatch, PdfObject, PdfOperation } from '../domain/models';

export type HostMessage =
  | { type: 'initialize'; data: ArrayBuffer; uri: string; config: EditorConfig }
  | { type: 'previewPending'; revision: number; dirty: boolean }
  | { type: 'preview'; revision: number; data: ArrayBuffer; original?: ArrayBuffer; sourcePages?: Array<number | null>; objects: PdfObject[]; removedIds: string[] }
  | { type: 'command'; command: string; payload?: unknown }
  | { type: 'error'; message: string };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'edit'; label: string; operations: PdfOperation[] }
  | { type: 'save' }
  | { type: 'saveAs' }
  | { type: 'selectPdfToInsert' }
  | { type: 'inputObjectText'; pageIndex: number; x: number; y: number }
  | { type: 'exportPages'; pages: number[] }
  | { type: 'metadata'; patch: MetadataPatch }
  | { type: 'hostCommand'; command: 'undo' | 'redo' }
  | { type: 'alert'; level: 'info' | 'warning' | 'error'; message: string };

export interface EditorConfig {
  defaultZoom: number;
  renderQuality: number;
  showThumbnails: boolean;
  locale: 'en' | 'ja';
  workerUri: string;
}
