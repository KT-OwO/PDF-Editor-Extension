import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import type { PdfObject } from '../src/domain/models';
import { PdfLibEngine } from '../src/infrastructure/pdf/pdfLibEngine';

describe('PdfLibEngine', () => {
  it('adds content, metadata, and pages to a valid PDF', async () => {
    const input = await PDFDocument.create(); input.addPage([300, 400]);
    const engine = new PdfLibEngine(); await engine.open(await input.save());
    await engine.apply({ kind: 'addObject', object: { id: 'text', pageIndex: 0, type: 'text', x: 30, y: 330, width: 200, height: 20, rotation: 0, opacity: 1, editable: true, source: 'added', text: 'Offline PDF Editor', fontSize: 18, color: '#224488' } });
    await engine.apply({ kind: 'addObject', object: { id: 'rect', pageIndex: 0, type: 'rectangle', x: 20, y: 20, width: 100, height: 80, rotation: 0, opacity: 0.5, editable: true, source: 'added', fillColor: '#ffcc00', strokeColor: '#000000' } });
    await engine.apply({ kind: 'metadata', patch: { title: 'Engine test', author: 'Vitest' } });
    await engine.apply({ kind: 'addPage', index: 1, width: 200, height: 200 });
    const bytes = await engine.save(); await engine.dispose();
    const output = await PDFDocument.load(bytes);
    expect(output.getPageCount()).toBe(2); expect(output.getTitle()).toBe('Engine test'); expect(output.getAuthor()).toBe('Vitest');
  });

  it('rotates, duplicates and removes pages', async () => {
    const input = await PDFDocument.create(); input.addPage([300, 400]); input.addPage([500, 600]);
    const engine = new PdfLibEngine(); await engine.open(await input.save());
    await engine.apply({ kind: 'rotatePage', index: 0, angle: 90 }); await engine.apply({ kind: 'duplicatePage', index: 0 }); await engine.apply({ kind: 'removePage', index: 2 });
    const output = await PDFDocument.load(await engine.save());
    expect(output.getPageCount()).toBe(2); expect(output.getPage(0).getRotation().angle).toBe(90);
  });

  it('keeps an edit attached to its page and erases its original bounds when moved', async () => {
    const input = await PDFDocument.create();
    input.addPage([300, 400]).drawRectangle({ x: 10, y: 20, width: 40, height: 50 });
    input.addPage([500, 600]);
    const engine = new PdfLibEngine();
    await engine.open(await input.save());
    const object: PdfObject = {
      id: 'existing', pageIndex: 0, type: 'rectangle', source: 'existing', editable: true,
      x: 120, y: 130, width: 40, height: 50, opacity: 1, rotation: 0,
      originalBounds: { x: 10, y: 20, width: 40, height: 50 },
    };
    await engine.apply({ kind: 'updateObject', id: object.id, pageIndex: 0, patch: object });
    await engine.apply({ kind: 'movePage', from: 0, to: 1 });
    const result = await PDFDocument.load(await engine.save());
    expect(engine.previewLayout.sourcePages).toEqual([1, 0]);
    expect(engine.previewLayout.objects[0]?.pageIndex).toBe(1);
    const contents = result.getPage(1).node.Contents() as PDFArray;
    const redraw = contents.lookup(contents.size() - 1, PDFRawStream);
    const operators = Buffer.from(decodePDFRawStream(redraw).decode()).toString();
    expect(operators).toContain('1 0 0 1 9 19 cm');
    expect(operators).toContain('1 0 0 1 120 130 cm');
  });
});
