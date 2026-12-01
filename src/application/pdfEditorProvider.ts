import * as vscode from 'vscode';
import { PDFDocument } from 'pdf-lib';
import { PdfEditorDocument } from './pdfDocument';
import type { PdfOperation } from '../domain/models';
import type { EditorConfig, WebviewMessage } from '../shared/protocol';

function nonce(): string { return [...crypto.getRandomValues(new Uint8Array(16))].map(value => value.toString(16).padStart(2, '0')).join(''); }

function isMessage(value: unknown): value is WebviewMessage {
  return !!value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string';
}

export class PdfEditorProvider implements vscode.CustomEditorProvider<PdfEditorDocument> {
  static readonly viewType = 'pdfEditor.editor';
  private readonly changeEmitter = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<PdfEditorDocument> | vscode.CustomDocumentContentChangeEvent<PdfEditorDocument>>();
  readonly onDidChangeCustomDocument = this.changeEmitter.event;
  private panels = new Map<string, Set<vscode.WebviewPanel>>();
  private documents = new Map<string, PdfEditorDocument>();
  activePanel?: vscode.WebviewPanel;

  constructor(private readonly context: vscode.ExtensionContext) {}

  async openCustomDocument(uri: vscode.Uri, openContext: vscode.CustomDocumentOpenContext): Promise<PdfEditorDocument> {
    const stat = await vscode.workspace.fs.stat(uri);
    const max = vscode.workspace.getConfiguration('pdfEditor').get<number>('maxFileSizeMB', 200) * 1024 * 1024;
    if (stat.size > max) {
      const choice = await vscode.window.showWarningMessage(`This PDF is ${(stat.size / 1024 / 1024).toFixed(1)} MB. Loading it may use substantial memory.`, { modal: true }, 'Open');
      if (choice !== 'Open') throw new Error('Open cancelled.');
    }
    const document = await PdfEditorDocument.create(uri, openContext.backupId);
    this.documents.set(uri.toString(), document);
    return document;
  }

  async resolveCustomEditor(document: PdfEditorDocument, panel: vscode.WebviewPanel): Promise<void> {
    panel.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'dist')] };
    panel.webview.html = this.html(panel.webview);
    this.activePanel = panel;
    const key = document.uri.toString();
    const set = this.panels.get(key) ?? new Set(); set.add(panel); this.panels.set(key, set);
    panel.onDidChangeViewState(() => { if (panel.active) this.activePanel = panel; });
    let ready = false;
    let sentRevision = -1;
    let sentBase = document.baseRevision;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const refresh = () => {
      if (!ready || disposed) return;
      const revision = document.revision;
      void panel.webview.postMessage({ type: 'previewPending', revision, dirty: document.dirty });
      clearTimeout(timer);
      if (sentRevision === revision) return;
      timer = setTimeout(async () => {
        try {
          const result = await document.preview();
          if (disposed || revision !== document.revision || revision === sentRevision) return;
          const baseRevision = document.baseRevision;
          const original = sentBase === baseRevision ? undefined : document.bytes.slice().buffer;
          sentRevision = revision;
          sentBase = baseRevision;
          await panel.webview.postMessage({
            type: 'preview', revision, original, data: new Uint8Array(result.bytes).buffer,
            sourcePages: result.sourcePages, objects: result.objects, removedIds: result.removedIds,
          });
        } catch (error) {
          if (!disposed && revision === document.revision) {
            void panel.webview.postMessage({ type: 'error', message: String(error) });
          }
        }
      }, 60);
    };
    const subscription = document.onDidChangeContent(refresh);
    panel.onDidDispose(() => {
      disposed = true;
      clearTimeout(timer);
      subscription.dispose();
      set.delete(panel);
      if (!set.size) this.panels.delete(key);
    });
    panel.webview.onDidReceiveMessage(async message => {
      if (message?.type === 'ready') sentBase = document.baseRevision;
      await this.handleMessage(document, panel, message);
      if (message?.type === 'ready') {
        ready = true;
        if (document.revision === 0 && !document.dirty) sentRevision = 0;
        refresh();
      }
    });
  }

  async saveCustomDocument(document: PdfEditorDocument, cancellation: vscode.CancellationToken): Promise<void> {
    if (cancellation.isCancellationRequested) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Saving PDF…' }, () => document.save());
  }

  async saveCustomDocumentAs(document: PdfEditorDocument, destination: vscode.Uri, cancellation: vscode.CancellationToken): Promise<void> {
    if (cancellation.isCancellationRequested) return;
    await document.save(destination);
  }

  async revertCustomDocument(document: PdfEditorDocument, cancellation: vscode.CancellationToken): Promise<void> {
    if (!cancellation.isCancellationRequested) await document.revert();
  }

  backupCustomDocument(document: PdfEditorDocument, context: vscode.CustomDocumentBackupContext, cancellation: vscode.CancellationToken): Thenable<vscode.CustomDocumentBackup> {
    if (cancellation.isCancellationRequested || !vscode.workspace.getConfiguration('pdfEditor').get('backupEnabled', true)) return Promise.reject(new Error('Backup disabled.'));
    return document.backup(context.destination);
  }

  sendCommand(command: string, payload?: unknown): void { this.activePanel?.webview.postMessage({ type: 'command', command, payload }); }

  private async handleMessage(document: PdfEditorDocument, panel: vscode.WebviewPanel, raw: unknown): Promise<void> {
    if (!isMessage(raw)) return;
    try {
      switch (raw.type) {
        case 'ready': {
          const configuration = vscode.workspace.getConfiguration('pdfEditor');
          const requested = configuration.get<'auto' | 'en' | 'ja'>('locale', 'auto');
          const config: EditorConfig = {
            defaultZoom: configuration.get('defaultZoom', 1), renderQuality: configuration.get('renderQuality', 1.5),
            showThumbnails: configuration.get('showThumbnails', true), locale: requested === 'auto' ? (vscode.env.language.startsWith('ja') ? 'ja' : 'en') : requested,
            workerUri: panel.webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'pdf.worker.js')).toString(),
          };
          const bytes = document.bytes.slice();
          await panel.webview.postMessage({ type: 'initialize', data: bytes.buffer, uri: document.uri.toString(), config });
          break;
        }
        case 'edit': {
          if (!Array.isArray(raw.operations) || raw.operations.length > 10_000) throw new Error('Invalid edit payload.');
          const before = document.edits;
          const after = [...before, ...structuredClone(raw.operations)];
          document.replaceOperations(after);
          this.changeEmitter.fire({ document, label: String(raw.label).slice(0, 80), undo: async () => document.replaceOperations(before), redo: async () => document.replaceOperations(after) });
          break;
        }
        case 'save': await vscode.commands.executeCommand('workbench.action.files.save'); break;
        case 'saveAs': await vscode.commands.executeCommand('workbench.action.files.saveAs'); break;
        case 'hostCommand': await vscode.commands.executeCommand(raw.command); break;
        case 'alert': {
          const method = raw.level === 'error' ? 'showErrorMessage' : raw.level === 'warning' ? 'showWarningMessage' : 'showInformationMessage';
          await vscode.window[method](String(raw.message).slice(0, 2000)); break;
        }
        case 'metadata': this.appendOperation(document, { kind: 'metadata', patch: raw.patch }, 'Edit metadata'); break;
        case 'openFile': await this.openAuxiliaryFile(document, panel, raw.purpose); break;
        case 'inputObjectText': {
          if (!['text', 'comment'].includes(raw.objectType) || !Number.isInteger(raw.pageIndex) || raw.pageIndex < 0 ||
              !Number.isFinite(raw.x) || !Number.isFinite(raw.y)) break;
          const text = await vscode.window.showInputBox({ prompt: raw.objectType === 'text' ? 'PDF text' : 'PDF comment' });
          if (text) await panel.webview.postMessage({ type: 'command', command: 'addTextObject', payload: { ...raw, text } });
          break;
        }
        case 'exportPages': await this.exportPages(document, raw.pages); break;
        case 'exportImage': await this.exportImage(raw.dataUrl, raw.suggestedName); break;
      }
    } catch (error) { const message = error instanceof Error ? error.message : String(error); panel.webview.postMessage({ type: 'error', message }); vscode.window.showErrorMessage(`PDF Editor: ${message}`); }
  }

  private appendOperation(document: PdfEditorDocument, operation: PdfOperation, label: string): void {
    const before = document.edits; const after = [...before, operation];
    document.replaceOperations(after);
    this.changeEmitter.fire({ document, label, undo: async () => document.replaceOperations(before), redo: async () => document.replaceOperations(after) });
  }

  private async openAuxiliaryFile(document: PdfEditorDocument, panel: vscode.WebviewPanel, purpose: 'image' | 'insertPdf' | 'replaceImage'): Promise<void> {
    const isPdf = purpose === 'insertPdf';
    const selection = await vscode.window.showOpenDialog({ canSelectMany: false, filters: isPdf ? { PDF: ['pdf'] } : { Images: ['png', 'jpg', 'jpeg'] } });
    if (!selection?.[0]) return;
    const bytes = await vscode.workspace.fs.readFile(selection[0]);
    if (isPdf) panel.webview.postMessage({ type: 'command', command: 'insertPdfData', payload: Buffer.from(bytes).toString('base64') });
    else {
      const extension = selection[0].path.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
      panel.webview.postMessage({ type: 'command', command: purpose === 'replaceImage' ? 'replaceImageData' : 'imageData', payload: `data:image/${extension};base64,${Buffer.from(bytes).toString('base64')}` });
    }
  }

  private async exportPages(document: PdfEditorDocument, indices: number[]): Promise<void> {
    const target = await vscode.window.showSaveDialog({ filters: { PDF: ['pdf'] }, defaultUri: vscode.Uri.joinPath(document.uri, '..', 'extracted.pdf') });
    if (!target) return;
    const source = await PDFDocument.load(await document.serialize()); const output = await PDFDocument.create();
    const valid = indices.filter(value => Number.isInteger(value) && value >= 0 && value < source.getPageCount());
    const copies = await output.copyPages(source, valid); copies.forEach(page => output.addPage(page));
    await vscode.workspace.fs.writeFile(target, await output.save());
  }

  private async exportImage(dataUrl: string, suggestedName: string): Promise<void> {
    const match = /^data:image\/(png|jpeg);base64,(.+)$/s.exec(dataUrl); if (!match?.[1] || !match[2]) throw new Error('Invalid image data.');
    const extension = match[1] === 'jpeg' ? 'jpg' : 'png'; const target = await vscode.window.showSaveDialog({ filters: { Images: [extension] }, defaultUri: vscode.Uri.file(`${suggestedName}.${extension}`) }); if (!target) return;
    await vscode.workspace.fs.writeFile(target, Buffer.from(match[2], 'base64'));
  }


  private html(webview: vscode.Webview): string {
    const token = nonce(); const script = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'dist', 'webview.js'));
    return `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: blob:; font-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${token}'; worker-src ${webview.cspSource} blob:;"><title>PDF Editor</title></head><body><div id="app" aria-live="polite"></div><script nonce="${token}" src="${script}"></script></body></html>`;
  }
}
