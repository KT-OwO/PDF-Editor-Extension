import type { MetadataPatch, PdfObject, PdfOperation } from './models';

export interface PdfEngine {
  open(data: Uint8Array): Promise<void>;
  getPageCount(): Promise<number>;
  getPageObjects(pageIndex: number): Promise<PdfObject[]>;
  apply(operation: PdfOperation): Promise<void>;
  setMetadata(patch: MetadataPatch): Promise<void>;
  save(): Promise<Uint8Array>;
  dispose(): Promise<void>;
}
