import * as vscode from 'vscode';
import { PDFDocument } from 'pdf-lib';
import { PdfEditorProvider } from './application/pdfEditorProvider';

export function activate(context: vscode.ExtensionContext): void {
  const provider = new PdfEditorProvider(context);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(PdfEditorProvider.viewType, provider, { supportsMultipleEditorsPerDocument: true, webviewOptions: { retainContextWhenHidden: true } }));

  const register = (name: string, callback: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(`pdfEditor.${name}`, callback));
  register('new', async () => {
    const target = await vscode.window.showSaveDialog({ filters: { PDF: ['pdf'] }, saveLabel: 'Create PDF' }); if (!target) return;
    const pdf = await PDFDocument.create(); pdf.addPage([595.28, 841.89]); await vscode.workspace.fs.writeFile(target, await pdf.save());
    await vscode.commands.executeCommand('vscode.openWith', target, PdfEditorProvider.viewType);
  });
  register('open', async (uri?: vscode.Uri) => {
    const target = uri ?? (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { PDF: ['pdf'] } }))?.[0];
    if (target) await vscode.commands.executeCommand('vscode.openWith', target, PdfEditorProvider.viewType);
  });
  register('save', () => vscode.commands.executeCommand('workbench.action.files.save'));
  register('saveAs', () => vscode.commands.executeCommand('workbench.action.files.saveAs'));
  register('undo', () => vscode.commands.executeCommand('undo'));
  register('redo', () => vscode.commands.executeCommand('redo'));
  register('find', () => provider.sendCommand('find'));
  register('zoomIn', () => provider.sendCommand('zoomIn'));
  register('zoomOut', () => provider.sendCommand('zoomOut'));
  register('metadata', () => provider.sendCommand('metadata'));
  register('replaceAll', () => provider.sendCommand('replaceAll'));
  register('flattenForms', () => provider.sendCommand('flattenForms'));
  register('resizePage', () => provider.sendCommand('resizePage'));
  register('cropPage', () => provider.sendCommand('cropPage'));
  register('merge', async (uri?: vscode.Uri) => mergePdfs(uri));
  register('split', () => provider.sendCommand('split'));
}

async function mergePdfs(initial?: vscode.Uri): Promise<void> {
  const selected = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { PDF: ['pdf'] }, title: 'Select PDFs in merge order' });
  const sources = [...(initial ? [initial] : []), ...(selected ?? [])].filter((uri, index, all) => all.findIndex(other => other.toString() === uri.toString()) === index);
  if (sources.length < 2) { vscode.window.showInformationMessage('Select at least two PDF files to merge.'); return; }
  const target = await vscode.window.showSaveDialog({ filters: { PDF: ['pdf'] }, saveLabel: 'Merge' }); if (!target) return;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Merging PDFs…', cancellable: false }, async progress => {
    const output = await PDFDocument.create();
    for (let index = 0; index < sources.length; index++) { const source = await PDFDocument.load(await vscode.workspace.fs.readFile(sources[index]!)); const pages = await output.copyPages(source, source.getPageIndices()); pages.forEach(page => output.addPage(page)); progress.report({ increment: 100 / sources.length }); }
    await vscode.workspace.fs.writeFile(target, await output.save());
  });
  await vscode.commands.executeCommand('vscode.openWith', target, PdfEditorProvider.viewType);
}

export function deactivate(): void {}
