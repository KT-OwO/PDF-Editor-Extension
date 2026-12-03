import * as vscode from 'vscode';
import { PDFDocument } from 'pdf-lib';
import { PdfEditorProvider } from './application/pdfEditorProvider';
import { editorLocaleFor } from './shared/locale';

const tr = (en: string, ja: string) => editorLocaleFor(vscode.env.language) === 'ja' ? ja : en;

export function activate(context: vscode.ExtensionContext): void {
  const provider = new PdfEditorProvider(context);
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(PdfEditorProvider.viewType, provider, { supportsMultipleEditorsPerDocument: true, webviewOptions: { retainContextWhenHidden: true } }));

  const register = (name: string, callback: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(`pdfEditor.${name}`, callback));
  register('new', async () => {
    const target = await vscode.window.showSaveDialog({ filters: { PDF: ['pdf'] }, saveLabel: tr('Create PDF', 'PDF を作成') }); if (!target) return;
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
  const selected = await vscode.window.showOpenDialog({ canSelectMany: true, filters: { PDF: ['pdf'] }, title: tr('Select PDFs in merge order', '結合する順に PDF を選択') });
  const sources = [...(initial ? [initial] : []), ...(selected ?? [])].filter((uri, index, all) => all.findIndex(other => other.toString() === uri.toString()) === index);
  if (sources.length < 2) { vscode.window.showInformationMessage(tr('Select at least two PDF files to merge.', '結合する PDF を2つ以上選択してください。')); return; }
  const target = await vscode.window.showSaveDialog({ filters: { PDF: ['pdf'] }, saveLabel: tr('Merge', '結合') }); if (!target) return;
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: tr('Merging PDFs…', 'PDF を結合中…'), cancellable: false }, async progress => {
    const output = await PDFDocument.create();
    for (let index = 0; index < sources.length; index++) { const source = await PDFDocument.load(await vscode.workspace.fs.readFile(sources[index]!)); const pages = await output.copyPages(source, source.getPageIndices()); pages.forEach(page => output.addPage(page)); progress.report({ increment: 100 / sources.length }); }
    await vscode.workspace.fs.writeFile(target, await output.save());
  });
  await vscode.commands.executeCommand('vscode.openWith', target, PdfEditorProvider.viewType);
}

export function deactivate(): void {}
