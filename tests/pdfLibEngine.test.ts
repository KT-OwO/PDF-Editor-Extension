import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, StandardFonts, decodePDFRawStream } from 'pdf-lib';
import type { PdfObject } from '../src/domain/models';
import { PdfLibEngine } from '../src/infrastructure/pdf/pdfLibEngine';

const fixtureFont = ['C:/Windows/Fonts/arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']
  .find(path => existsSync(path));

describe('PdfLibEngine', () => {
  it('writes inserted rectangles and ellipses as stroke-only paths when a fill is absent', async () => {
    const input = await PDFDocument.create();
    input.addPage();
    const engine = new PdfLibEngine();
    await engine.open(await input.save());
    for (const type of ['rectangle', 'ellipse'] as const) {
      await engine.apply({
        kind: 'addObject',
        object: {
          id: type, type, pageIndex: 0, x: 20, y: 20, width: 40, height: 30,
          rotation: 0, opacity: 1, editable: true, source: 'added', strokeColor: '#e44747',
        },
      });
    }
    const output = await PDFDocument.load(await engine.save());
    const contents = output.getPage(0).node.Contents() as PDFArray;
    const stream = contents.lookup(contents.size() - 1, PDFRawStream);
    const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString().split(/\r?\n/);
    expect(operators.filter(line => line === 'S')).toHaveLength(2);
    expect(operators).not.toContain('B');
    expect(operators).not.toContain('f');
  });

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

  it('keeps the original Times bold face when adding characters from its encoding', async () => {
    const input = await PDFDocument.create();
    const font = await input.embedFont(StandardFonts.TimesRomanBold);
    input.addPage().drawText('Cafe', { font, x: 100, y: 600, size: 16 });
    const engine = new PdfLibEngine();
    await engine.open(await input.save());
    const object: PdfObject = {
      id: 'original-text', pageIndex: 0, type: 'text', source: 'existing', editable: true,
      x: 100, y: 600, width: 50, height: 16, opacity: 1, rotation: 0,
      text: 'Café', fontSize: 16, fontFamily: StandardFonts.TimesRomanBold,
    };
    await engine.apply({ kind: 'updateObject', id: object.id, pageIndex: 0, patch: object });
    const output = await PDFDocument.load(await engine.save());
    const contents = output.getPage(0).node.Contents() as PDFArray;
    const operators = Buffer.from(decodePDFRawStream(contents.lookup(contents.size() - 1, PDFRawStream)).decode()).toString();
    const fontKey = operators.match(/\/(\S+) 16 Tf/)?.[1];
    expect(fontKey).toBeDefined();
    const fonts = output.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    const usedFont = fonts.lookup(PDFName.of(fontKey!), PDFDict);
    expect(usedFont.lookup(PDFName.of('BaseFont'), PDFName).decodeText()).toBe(StandardFonts.TimesRomanBold);
  });

  it.skipIf(!fixtureFont)('saves an edit when the embedded subset has no italicAngle metadata', async () => {
    const input = await PDFDocument.create();
    input.registerFontkit(fontkit);
    const font = await input.embedFont(await readFile(fixtureFont!), { subset: true });
    input.addPage().drawText('Original', { font, x: 100, y: 600, size: 16 });
    const inputBytes = await input.save();
    const source = await PDFDocument.load(inputBytes);
    const fonts = source.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
    const composite = fonts.lookup(fonts.keys()[0]!, PDFDict);
    const family = composite.lookup(PDFName.of('BaseFont'), PDFName).decodeText();
    const face = composite.lookup(PDFName.of('DescendantFonts'), PDFArray).lookup(0, PDFDict);
    const descriptor = face.lookup(PDFName.of('FontDescriptor'), PDFDict);
    const stream = source.context.lookup(descriptor.get(PDFName.of('FontFile2')));
    if (!(stream instanceof PDFRawStream)) throw new Error('Expected a TrueType subset in the fixture PDF');
    const subset = fontkit.create(decodePDFRawStream(stream).decode());
    expect(() => subset.italicAngle).toThrow(/italicAngle/);

    const engine = new PdfLibEngine();
    await engine.open(inputBytes);
    const object: PdfObject = {
      id: 'original-text', pageIndex: 0, type: 'text', source: 'existing', editable: true,
      x: 100, y: 600, width: 100, height: 16, opacity: 1, rotation: 0,
      text: 'Changed', fontSize: 16, fontFamily: family,
    };
    await engine.apply({ kind: 'updateObject', id: object.id, pageIndex: 0, patch: object });
    const output = await PDFDocument.load(await engine.save());
    const contents = output.getPage(0).node.Contents() as PDFArray;
    const operators = Buffer.from(decodePDFRawStream(contents.lookup(contents.size() - 1, PDFRawStream)).decode()).toString();
    expect(operators).toContain('<4368616E676564> Tj');
  });
});
