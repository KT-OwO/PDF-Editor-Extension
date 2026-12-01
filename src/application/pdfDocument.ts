import * as vscode from 'vscode';
import type { PdfOperation } from '../domain/models';
import { PdfLibEngine } from '../infrastructure/pdf/pdfLibEngine';

interface BackupPayload { version: 1; source: string; operations: PdfOperation[]; original?: string }

export class PdfEditorDocument implements vscode.CustomDocument {
  private original: Uint8Array;
  private operations: PdfOperation[] = [];
  private savedOperations = this.operations;
  private savedBytes: Uint8Array;
  private cached?: { operations: PdfOperation[]; result: ReturnType<PdfEditorDocument['render']> };
  revision = 0;
  baseRevision = 0;
  private readonly changeEmitter = new vscode.EventEmitter<void>();
  readonly onDidDispose = new vscode.EventEmitter<void>().event;
  readonly onDidChangeContent = this.changeEmitter.event;

  private constructor(readonly uri: vscode.Uri, bytes: Uint8Array) {
    this.original = bytes;
    this.savedBytes = bytes;
  }

  static async create(uri: vscode.Uri, backupId?: string): Promise<PdfEditorDocument> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    const document = new PdfEditorDocument(uri, bytes);
    if (backupId) {
      try {
        const payload = JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.parse(backupId))).toString('utf8')) as BackupPayload;
        if (payload.version === 1) {
          if (payload.original) document.original = Buffer.from(payload.original, 'base64');
          document.operations = payload.operations;
        }
      } catch { /* VS Code may provide a stale backup */ }
    }
    return document;
  }

  get bytes(): Uint8Array { return this.original; }
  get edits(): PdfOperation[] { return this.operations; }
  get dirty(): boolean { return this.operations !== this.savedOperations; }

  replaceOperations(operations: PdfOperation[]): void {
    this.operations = operations;
    this.revision++;
    this.changeEmitter.fire();
  }

  async serialize(): Promise<Uint8Array> {
    return (await this.preview()).bytes;
  }

  preview() {
    if (this.cached?.operations === this.operations) return this.cached.result;
    const operations = this.operations;
    const result = this.render(this.original, operations);
    this.cached = { operations, result };
    void result.catch(() => { if (this.cached?.result === result) this.cached = undefined; });
    return result;
  }

  private async render(original: Uint8Array, operations: PdfOperation[]) {
    if (!operations.length) return { bytes: original, sourcePages: undefined, objects: [], removedIds: [] };
    const engine = new PdfLibEngine();
    await engine.open(original);
    try {
      for (const operation of operations) await engine.apply(operation);
      return { bytes: await engine.save(), ...engine.previewLayout };
    }
    finally { await engine.dispose(); }
  }

  async save(target = this.uri): Promise<void> {
    const operations = this.operations;
    const result = await this.serialize();
    const temporary = target.with({ path: `${target.path}.pdf-editor-${crypto.randomUUID()}.tmp` });
    try {
      await vscode.workspace.fs.writeFile(temporary, result);
      await vscode.workspace.fs.rename(temporary, target, { overwrite: true });
    } catch (error) {
      await vscode.workspace.fs.delete(temporary).then(undefined, () => undefined);
      throw error;
    }
    if (target.toString() === this.uri.toString()) {
      this.savedOperations = operations;
      this.savedBytes = result;
      this.changeEmitter.fire();
    }
  }

  async revert(): Promise<void> {
    const bytes = await vscode.workspace.fs.readFile(this.uri);
    if (!Buffer.from(bytes).equals(this.savedBytes)) {
      this.original = this.savedBytes = bytes;
      this.savedOperations = [];
      this.cached = undefined;
      this.baseRevision++;
    }
    this.replaceOperations(this.savedOperations);
  }

  async backup(destination: vscode.Uri): Promise<vscode.CustomDocumentBackup> {
    const payload: BackupPayload = { version: 1, source: this.uri.toString(), operations: this.operations };
    if (this.original !== this.savedBytes) payload.original = Buffer.from(this.original).toString('base64');
    await vscode.workspace.fs.writeFile(destination, Buffer.from(JSON.stringify(payload), 'utf8'));
    return { id: destination.toString(), delete: () => vscode.workspace.fs.delete(destination).then(undefined, () => undefined) };
  }

  dispose(): void { this.changeEmitter.dispose(); }
}
