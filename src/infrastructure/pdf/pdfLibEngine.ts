import * as fs from 'node:fs/promises';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFPage, PDFFont, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { MetadataPatch, PdfObject, PdfOperation } from '../../domain/models';
import type { PdfEngine } from '../../domain/pdfEngine';

function color(value = '#000000') {
  const normalized = /^#[0-9a-f]{6}$/i.test(value) ? value.slice(1) : '000000';
  return rgb(parseInt(normalized.slice(0, 2), 16) / 255, parseInt(normalized.slice(2, 4), 16) / 255, parseInt(normalized.slice(4, 6), 16) / 255);
}

function decodeDataUrl(value: string): { mime: string; bytes: Uint8Array } {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(value);
  if (!match?.[1] || !match[2]) throw new Error('Invalid embedded image data.');
  return { mime: match[1], bytes: new Uint8Array(Buffer.from(match[2], 'base64')) };
}

export class PdfLibEngine implements PdfEngine {
  private document?: PDFDocument;
  private regularFont?: PDFFont;
  private objects = new Map<string, PdfObject>();
  private removedObjects = new Map<string, PdfObject>();
  private sourcePages: Array<number | null> = [];
  private nextCopyId = 0;

  async open(data: Uint8Array): Promise<void> {
    this.document = await PDFDocument.load(data, { ignoreEncryption: false, updateMetadata: false });
    this.document.registerFontkit({
      create(data) {
        const font = fontkit.create(data);
        const faces = (font as typeof font & { fonts?: Array<typeof font> }).fonts;
        return faces?.[0] ?? font;
      },
    });
    this.sourcePages = this.document.getPageIndices();
  }

  get previewLayout() {
    return { sourcePages: this.sourcePages, objects: [...this.objects.values()], removedIds: [...this.removedObjects.keys()] };
  }

  async getPageCount(): Promise<number> { return this.requireDocument().getPageCount(); }
  async getPageObjects(_pageIndex: number): Promise<PdfObject[]> { return []; }

  async apply(operation: PdfOperation): Promise<void> {
    const doc = this.requireDocument();
    switch (operation.kind) {
      case 'addObject':
        this.objects.set(operation.object.id, operation.object);
        break;
      case 'updateObject': {
        const object = { ...(this.objects.get(operation.id) ?? operation.patch), ...operation.patch, id: operation.id, pageIndex: operation.pageIndex } as PdfObject;
        this.objects.set(operation.id, object);
        break;
      }
      case 'removeObject': {
        const object = operation.object ?? this.objects.get(operation.id);
        if (object?.source === 'existing') this.removedObjects.set(object.id, object);
        this.objects.delete(operation.id);
        break;
      }
      case 'addPage': {
        const index = Math.min(operation.index, doc.getPageCount());
        const page = doc.insertPage(index, [operation.width ?? 595.28, operation.height ?? 841.89]);
        this.insertPageSlots(index, [null]);
        page.drawText('');
        break;
      }
      case 'removePage':
        if (doc.getPageCount() > 1 && operation.index < doc.getPageCount()) {
          doc.removePage(operation.index);
          this.sourcePages.splice(operation.index, 1);
          this.remapObjects(index => index === operation.index ? null : index > operation.index ? index - 1 : index);
        }
        break;
      case 'movePage': {
        if (operation.from === operation.to) break;
        const page = doc.getPage(operation.from);
        doc.removePage(operation.from);
        const to = Math.min(operation.to, doc.getPageCount());
        doc.insertPage(to, page);
        const [source] = this.sourcePages.splice(operation.from, 1);
        this.sourcePages.splice(to, 0, source ?? null);
        this.remapObjects(index => {
          if (index === operation.from) return to;
          const remaining = index > operation.from ? index - 1 : index;
          return remaining >= to ? remaining + 1 : remaining;
        });
        break;
      }
      case 'rotatePage': {
        const page = doc.getPage(operation.index);
        page.setRotation(degrees((page.getRotation().angle + operation.angle) % 360));
        break;
      }
      case 'duplicatePage': {
        const [copy] = await doc.copyPages(doc, [operation.index]);
        if (copy) {
          const index = operation.index + 1;
          doc.insertPage(index, copy);
          const trackedObjects = [...this.objects.values()].filter(object => object.pageIndex === operation.index);
          const removedObjects = [...this.removedObjects.values()].filter(object => object.pageIndex === operation.index);
          this.insertPageSlots(index, [null]);
          for (const object of trackedObjects) {
            const id = `copy-${this.nextCopyId++}`;
            this.objects.set(id, { ...object, id, pageIndex: index });
          }
          for (const object of removedObjects) this.removedObjects.set(`copy-${this.nextCopyId++}`, { ...object, pageIndex: index });
        }
        break;
      }
      case 'resizePage': doc.getPage(operation.index).setSize(operation.width, operation.height); break;
      case 'cropPage': doc.getPage(operation.index).setCropBox(operation.x, operation.y, operation.width, operation.height); break;
      case 'insertPdf': {
        const source = await PDFDocument.load(Buffer.from(operation.data, 'base64'));
        const indices = operation.pages ?? source.getPageIndices();
        const pages = await doc.copyPages(source, indices);
        pages.forEach((page, offset) => doc.insertPage(operation.index + offset, page));
        this.insertPageSlots(operation.index, pages.map(() => null));
        break;
      }
      case 'metadata': await this.setMetadata(operation.patch); break;
      case 'formValue': {
        const form = doc.getForm();
        const field = form.getFieldMaybe(operation.name);
        if (!field) break;
        if (typeof operation.value === 'boolean' && 'check' in field) operation.value ? (field as any).check() : (field as any).uncheck();
        else if ('setText' in field) (field as any).setText(String(operation.value));
        else if ('select' in field) (field as any).select(String(operation.value));
        break;
      }
      case 'flattenForms': doc.getForm().flatten(); break;
    }
  }

  private insertPageSlots(index: number, pages: null[]): void {
    this.sourcePages.splice(index, 0, ...pages);
    this.remapObjects(page => page >= index ? page + pages.length : page);
  }

  private remapObjects(remap: (index: number) => number | null): void {
    for (const objects of [this.objects, this.removedObjects]) {
      for (const [id, object] of objects) {
        const pageIndex = remap(object.pageIndex);
        if (pageIndex === null) objects.delete(id);
        else if (pageIndex !== object.pageIndex) objects.set(id, { ...object, pageIndex });
      }
    }
  }

  async setMetadata(patch: MetadataPatch): Promise<void> {
    const doc = this.requireDocument();
    if (patch.title !== undefined) doc.setTitle(patch.title);
    if (patch.author !== undefined) doc.setAuthor(patch.author);
    if (patch.subject !== undefined) doc.setSubject(patch.subject);
    if (patch.creator !== undefined) doc.setCreator(patch.creator);
    if (patch.keywords !== undefined) doc.setKeywords(patch.keywords.split(',').map(value => value.trim()).filter(Boolean));
    doc.setModificationDate(new Date());
  }

  async save(): Promise<Uint8Array> {
    const doc = this.requireDocument();
    const objects = [...this.objects.values()].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    for (const object of [...this.removedObjects.values(), ...objects]) {
      if (object.source === 'existing') this.eraseRegion(object);
    }
    for (const object of objects) {
      await this.drawObject(object);
    }
    try { doc.getForm().updateFieldAppearances(await this.getFont()); } catch { /* PDFs without forms */ }
    return doc.save({ addDefaultPage: true, useObjectStreams: true, objectsPerTick: 30 });
  }

  async dispose(): Promise<void> { this.document = undefined; this.objects.clear(); this.removedObjects.clear(); }

  private requireDocument(): PDFDocument {
    if (!this.document) throw new Error('PDF engine is not open.');
    return this.document;
  }

  private page(object: PdfObject): PDFPage { return this.requireDocument().getPage(object.pageIndex); }

  private eraseRegion(object: PdfObject): void {
    const page = this.page(object);
    const bounds = object.originalBounds ?? object;
    page.drawRectangle({ x: bounds.x - 1, y: bounds.y - 1, width: bounds.width + 2, height: bounds.height + 2, color: rgb(1, 1, 1) });
  }

  private async drawObject(object: PdfObject): Promise<void> {
    const page = this.page(object);
    const common = { opacity: object.opacity ?? 1, rotate: degrees(object.rotation ?? 0) };
    switch (object.type) {
      case 'text':
      case 'comment': {
        const font = await this.getFont(object.text, object.fontFamily);
        const size = object.fontSize ?? 14;
        page.drawText(object.type === 'comment' ? `Note: ${object.text ?? ''}` : object.text ?? '', {
          x: object.x, y: object.y, size, font, color: color(object.color), ...common,
          maxWidth: object.width > 0 ? object.width : undefined,
        });
        break;
      }
      case 'image': {
        if (!object.dataUrl) break;
        const image = decodeDataUrl(object.dataUrl);
        const embedded = image.mime.includes('png') ? await this.requireDocument().embedPng(image.bytes) : await this.requireDocument().embedJpg(image.bytes);
        page.drawImage(embedded, { x: object.x, y: object.y, width: object.width, height: object.height, ...common });
        break;
      }
      case 'rectangle':
      case 'highlight':
        page.drawRectangle({ x: object.x, y: object.y, width: object.width, height: object.height, color: color(object.fillColor ?? (object.type === 'highlight' ? '#fff000' : '#ffffff')), borderColor: color(object.strokeColor), borderWidth: object.strokeWidth ?? 1, opacity: object.type === 'highlight' ? 0.35 : common.opacity, rotate: common.rotate });
        break;
      case 'ellipse':
        page.drawEllipse({ x: object.x + object.width / 2, y: object.y + object.height / 2, xScale: object.width / 2, yScale: object.height / 2, color: color(object.fillColor ?? '#ffffff'), borderColor: color(object.strokeColor), borderWidth: object.strokeWidth ?? 1, opacity: common.opacity });
        break;
      case 'line':
      case 'arrow':
      case 'underline':
      case 'strikeout': {
        const thickness = object.strokeWidth ?? 1;
        const start = { x: object.x, y: object.y };
        const end = { x: object.x + object.width, y: object.y + object.height };
        page.drawLine({ start, end, thickness, color: color(object.strokeColor ?? object.color), opacity: common.opacity });
        if (object.type === 'arrow') {
          const angle = Math.atan2(end.y - start.y, end.x - start.x);
          for (const delta of [-0.55, 0.55]) page.drawLine({ start: end, end: { x: end.x - 12 * Math.cos(angle + delta), y: end.y - 12 * Math.sin(angle + delta) }, thickness, color: color(object.strokeColor) });
        }
        break;
      }
      case 'freehand': {
        const points = object.points ?? [];
        for (let index = 1; index < points.length; index++) {
          const previous = points[index - 1]; const current = points[index];
          if (previous && current) page.drawLine({ start: previous, end: current, thickness: object.strokeWidth ?? 2, color: color(object.strokeColor), opacity: common.opacity });
        }
        break;
      }
    }
  }

  private async getFont(text = '', family?: string): Promise<PDFFont> {
    const doc = this.requireDocument();
    if (!/[^\x00-\x7f]/.test(text)) {
      const requested = Object.values(StandardFonts).find(font => font === family && font !== StandardFonts.Symbol && font !== StandardFonts.ZapfDingbats);
      return doc.embedFont(requested ?? StandardFonts.Helvetica);
    }
    if (this.regularFont) return this.regularFont;
    const candidates = process.platform === 'win32'
      ? ['C:/Windows/Fonts/YuGothR.ttc', 'C:/Windows/Fonts/meiryo.ttc', 'C:/Windows/Fonts/msgothic.ttc']
      : process.platform === 'darwin'
        ? ['/System/Library/Fonts/ヒラギノ角ゴシック W3.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc']
        : ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'];
    for (const path of candidates) {
      try { this.regularFont = await doc.embedFont(await fs.readFile(path), { subset: true }); return this.regularFont; } catch { /* next */ }
    }
    throw new Error('No embeddable font supporting this text was found. Install Noto Sans CJK or choose an ASCII-only value.');
  }
}
