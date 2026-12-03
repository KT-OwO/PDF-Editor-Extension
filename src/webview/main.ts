import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { PdfObject, PdfObjectType, PdfOperation } from '../domain/models';
import { moveSegmentEndpoint, resizeAnchoredText, resizeFromCorner, type ResizeCorner, type SegmentEndpoint } from '../domain/geometry';
import type { EditorConfig, HostMessage, WebviewMessage } from '../shared/protocol';
import type { EditorLocale } from '../shared/locale';

declare function acquireVsCodeApi<T = unknown>(): { postMessage(message: WebviewMessage): void; getState(): T | undefined; setState(state: T): void };
type SelectionTool = 'select-shape' | 'select-text';
type InsertTool = 'text' | 'rectangle' | 'ellipse' | 'line' | 'arrow';
type Tool = SelectionTool | InsertTool;
const vscode = acquireVsCodeApi<{ zoom: number; page: number; tool: string; showSelectionMode?: boolean }>();

function isSelectionTool(tool: string): tool is SelectionTool {
  return tool === 'select-shape' || tool === 'select-text';
}

function isInsertTool(tool: string): tool is InsertTool {
  return ['text', 'rectangle', 'ellipse', 'line', 'arrow'].includes(tool);
}

function selectionToolFor(type: PdfObjectType): SelectionTool {
  return type === 'text' ? 'select-text' : 'select-shape';
}

function isSegment(object: PdfObject): boolean {
  return object.type === 'line' || object.type === 'arrow';
}

function hasCornerHandles(object: PdfObject): boolean {
  return object.type === 'rectangle' || object.type === 'ellipse';
}

interface RenderedFont {
  name?: string;
  loadedName?: string;
  fallbackName?: string;
  missingFile?: boolean;
  bold?: boolean;
  black?: boolean;
  italic?: boolean;
  systemFontInfo?: { css?: string };
}

const selectionLabels = {
  en: { shape: 'Select shapes', text: 'Select text', shapeSummary: 'Select (Shape)', textSummary: 'Select (Text)' },
  ja: { shape: '図形選択', text: '文字選択', shapeSummary: '選択（図形）', textSummary: '選択（文字）' },
};

const labels = {
  en: { select: 'Select', text: 'Text', shape: 'Shape', save: 'Save', pages: 'Pages', properties: 'Properties', noSelection: 'Select an object to edit its properties.', saved: 'Saved', modified: 'Modified', search: 'Find text…', addPage: 'Add page', deletePage: 'Delete page', rotate: 'Rotate', duplicate: 'Duplicate', insert: 'Insert PDF', metadata: 'Metadata', zoom: 'Zoom', delete: 'Delete', copy: 'Duplicate', front: 'Bring forward', back: 'Send backward' },
  ja: { select: '選択', text: '文字', shape: '図形', save: '保存', pages: 'ページ', properties: 'プロパティ', noSelection: '編集するオブジェクトを選択してください。', saved: '保存済み', modified: '未保存', search: 'テキストを検索…', addPage: 'ページ追加', deletePage: 'ページ削除', rotate: '回転', duplicate: '複製', insert: 'PDF挿入', metadata: 'メタデータ', zoom: '倍率', delete: '削除', copy: '複製', front: '前面へ', back: '背面へ' },
};

class App {
  private pdf?: PDFDocumentProxy;
  private originalPdf?: PDFDocumentProxy;
  private sourcePages?: Array<number | null>;
  private removedIds = new Set<string>();
  private previewRevision = -1;
  private layoutRevision = 0;
  private config?: EditorConfig;
  private locale: EditorLocale = document.documentElement.lang === 'ja' ? 'ja' : 'en';
  private objects = new Map<string, PdfObject>();
  private selected?: string;
  private selectedSource?: PdfObject;
  private zoom = vscode.getState()?.zoom ?? 1;
  private currentPage = vscode.getState()?.page ?? 0;
  private tool: Tool = 'select-shape';
  private showSelectionMode = vscode.getState()?.showSelectionMode ?? false;
  private rendered = new Set<number>();
  private root = document.querySelector<HTMLDivElement>('#app')!;
  private observer?: IntersectionObserver;
  private pageViews = new WeakMap<HTMLElement, PDFPageProxy>();
  private inlineText?: { id: string; input: HTMLTextAreaElement };
  private inlineTextMetrics?: CanvasRenderingContext2D;
  private renderedFonts = new Map<string, RenderedFont>();
  private draggingSegment?: string;
  private awaitingTextInput = false;

  constructor() {
    const savedTool = vscode.getState()?.tool;
    if (savedTool && (isSelectionTool(savedTool) || isInsertTool(savedTool))) this.tool = savedTool;
    else this.showSelectionMode = false;
    this.root.innerHTML = `<div class="loading"><span class="spinner"></span>${this.tr('Loading PDF editor…', 'PDF エディターを読み込み中…')}</div>`;
    window.addEventListener('message', event => this.receive(event.data as HostMessage));
    window.addEventListener('keydown', event => this.keydown(event));
    vscode.postMessage({ type: 'ready' });
  }

  private async receive(message: HostMessage): Promise<void> {
    try {
      if (message.type === 'initialize') {
        this.config = message.config; this.locale = message.config.locale; this.zoom = vscode.getState()?.zoom ?? message.config.defaultZoom;
        document.documentElement.lang = this.locale;
        pdfjs.GlobalWorkerOptions.workerSrc = message.config.workerUri;
        this.build();
        this.originalPdf = await this.loadPdf(message.data);
        if (!this.pdf) this.pdf = this.originalPdf;
        await this.buildPages();
      } else if (message.type === 'previewPending') {
        this.previewRevision = Math.max(this.previewRevision, message.revision);
        this.setModified(message.dirty);
      }
      else if (message.type === 'preview') await this.showPreview(message);
      else if (message.type === 'textInputResult') {
        this.awaitingTextInput = false;
        if (message.text && this.pdf && message.placement.pageIndex < this.pdf.numPages) {
          this.addObject({
            ...message.placement, type: 'text', text: message.text, textTopLeft: true, width: 4, height: 14,
          }, true);
        }
      }
      else if (message.type === 'command') await this.command(message.command, message.payload);
      else if (message.type === 'error') this.toast(message.message, true);
    } catch (error) { this.toast(error instanceof Error ? error.message : String(error), true); }
  }

  private tr(en: string, ja: string): string {
    return this.locale === 'ja' ? ja : en;
  }

  private pageLabel(page: number): string {
    return this.tr(`Page ${page}`, `${page} ページ`);
  }

  private objectLabel(type: PdfObjectType): string {
    switch (type) {
      case 'text': return labels[this.locale].text;
      case 'rectangle': return this.tr('Rectangle', '矩形');
      case 'ellipse': return this.tr('Ellipse', '円・楕円');
      case 'line': return this.tr('Line', '直線');
      case 'arrow': return this.tr('Arrow', '矢印');
      default: return labels[this.locale].shape;
    }
  }

  private loadPdf(data: ArrayBuffer): Promise<PDFDocumentProxy> {
    return pdfjs.getDocument({ data: new Uint8Array(data), isEvalSupported: false, useWorkerFetch: false }).promise;
  }

  private async showPreview(message: Extract<HostMessage, { type: 'preview' }>): Promise<void> {
    if (message.revision < this.previewRevision) return;
    const previous = this.pdf;
    const previousOriginal = this.originalPdf;
    const [pdf, original] = await Promise.all([
      this.loadPdf(message.data),
      message.original ? this.loadPdf(message.original) : Promise.resolve(undefined),
    ]);
    if (message.revision < this.previewRevision) {
      await pdf.destroy();
      await original?.destroy();
      return;
    }
    if (original) {
      this.originalPdf = original;
      this.renderedFonts.clear();
      this.select(undefined);
    }
    this.pdf = pdf;
    if (JSON.stringify(this.sourcePages) !== JSON.stringify(message.sourcePages) && previous?.numPages !== pdf.numPages) this.select(undefined);
    this.sourcePages = message.sourcePages;
    this.removedIds = new Set(message.removedIds);
    this.objects = new Map(message.objects.map(object => [object.id, object]));
    if (this.selected && !this.selectedObject) this.select(undefined);
    else if (!document.activeElement?.closest('#property-content')) this.renderProperties();
    await this.buildPages();
    if (previous && previous !== this.originalPdf && previous !== previousOriginal) await previous.destroy();
    if (original && previousOriginal) await previousOriginal.destroy();
  }

  private build(): void {
    const l = labels[this.locale];
    const modes = selectionLabels[this.locale];
    this.root.innerHTML = `<div class="editor-shell">
      <header class="toolbar" role="toolbar">
        <div class="toolbar-dropdown">
          <select id="selection-mode" aria-label="${l.select}">
            <option value="" disabled hidden>${l.select}</option>
            <option value="select-shape">${modes.shape}</option>
            <option value="select-text">${modes.text}</option>
          </select>
        </div>
        <div class="menu shape-picker toolbar-dropdown"><button type="button" data-menu="shape" aria-expanded="false" aria-controls="shape-options">${l.shape}</button><div id="shape-options" class="menu-items" hidden>${this.menuButton('rectangle')}${this.menuButton('ellipse')}${this.menuButton('line')}${this.menuButton('arrow')}</div></div>
        <button data-tool="text" title="${this.tr('Click the page to place text', 'ページをクリックして文字を配置')}"><span class="codicon codicon-symbol-text"></span>${l.text}</button>
        <span class="separator"></span><button data-action="undo" title="${this.tr('Undo', '元に戻す')}">↶</button><button data-action="redo" title="${this.tr('Redo', 'やり直す')}">↷</button>
        <button data-action="find" title="${this.tr('Find', '検索')}">⌕</button><span class="spacer"></span>
        <button data-action="zoomOut" title="${this.tr('Zoom out', '縮小')}">−</button><select id="zoom" aria-label="${l.zoom}"><option value="0.5">50%</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option><option value="2">200%</option><option value="fit-width">${this.tr('Fit width', '幅に合わせる')}</option><option value="fit-page">${this.tr('Fit page', 'ページ全体を表示')}</option></select><button data-action="zoomIn" title="${this.tr('Zoom in', '拡大')}">＋</button>
        <button class="primary" data-action="save">● ${l.save}</button>
      </header>
      <div class="searchbar hidden"><input id="search" placeholder="${l.search}"><span id="search-count"></span><button data-action="searchPrev" title="${this.tr('Previous match', '前の一致')}">↑</button><button data-action="searchNext" title="${this.tr('Next match', '次の一致')}">↓</button><button data-action="closeSearch" title="${this.tr('Close search', '検索を閉じる')}">×</button></div>
      <main><aside class="thumbnails"><div class="panel-title">${l.pages}</div><div id="thumbnail-list"></div><div class="page-actions"><button data-action="addPage" title="${l.addPage}">＋</button><button data-action="deletePage" title="${l.deletePage}">−</button><button data-action="rotatePage" title="${l.rotate}">↻</button><button data-action="duplicatePage" title="${l.duplicate}">⧉</button><button data-action="insertPdf" title="${l.insert}">⇥</button></div></aside>
      <section id="workspace" class="workspace"><div id="page-stack"></div></section><aside class="properties"><div class="panel-title">${l.properties}</div><div id="property-content"><p class="muted">${l.noSelection}</p></div></aside></main>
      <footer><span id="page-status"></span><span id="zoom-status">${Math.round(this.zoom * 100)}%</span><span class="spacer"></span><button data-action="metadata">${l.metadata}</button><span id="save-status">${l.saved}</span></footer>
      <div id="toast" class="toast hidden"></div></div>`;
    this.installStyles(); this.bind();
    this.setTool(this.tool, this.showSelectionMode);
    (this.root.querySelector('#zoom') as HTMLSelectElement).value = String(this.zoom);
    if (!this.config?.showThumbnails) this.root.querySelector('.thumbnails')?.classList.add('hidden');
  }

  private menuButton(tool: InsertTool): string { return `<button data-tool="${tool}">${this.objectLabel(tool)}</button>`; }

  private bind(): void {
    const shapePicker = this.root.querySelector<HTMLElement>('.shape-picker')!;
    const shapeToggle = shapePicker.querySelector<HTMLButtonElement>('[data-menu="shape"]')!;
    const shapeOptions = shapePicker.querySelector<HTMLElement>('#shape-options')!;
    const setShapePickerOpen = (open: boolean) => {
      shapeOptions.hidden = !open;
      shapeToggle.setAttribute('aria-expanded', String(open));
    };
    shapeToggle.onclick = () => setShapePickerOpen(shapeOptions.hidden);
    shapePicker.onkeydown = event => {
      if (event.key !== 'Escape' || shapeOptions.hidden) return;
      event.preventDefault();
      event.stopPropagation();
      setShapePickerOpen(false);
      shapeToggle.focus();
    };
    shapePicker.addEventListener('focusout', event => {
      if (!shapePicker.contains(event.relatedTarget as Node | null)) setShapePickerOpen(false);
    });
    this.root.onclick = event => {
      if (!shapePicker.contains(event.target as Node)) setShapePickerOpen(false);
    };
    const selectionMode = this.root.querySelector<HTMLSelectElement>('#selection-mode')!;
    selectionMode.onchange = () => {
      if (isSelectionTool(selectionMode.value)) this.setTool(selectionMode.value);
    };
    this.root.querySelectorAll<HTMLElement>('[data-tool]').forEach(element => {
      element.onclick = () => {
        if (shapeOptions.contains(element)) {
          shapeToggle.focus();
          setShapePickerOpen(false);
        }
        this.setTool(element.dataset.tool as Tool);
      };
    });
    this.root.querySelectorAll<HTMLElement>('[data-action]').forEach(element => element.onclick = () => this.action(element.dataset.action!));
    this.root.querySelector<HTMLSelectElement>('#zoom')!.onchange = event => {
      const value = (event.target as HTMLSelectElement).value;
      if (value === 'fit-width') this.fitWidth(); else if (value === 'fit-page') this.fitPage(); else this.setZoom(Number(value));
    };
    this.root.querySelector<HTMLInputElement>('#search')!.oninput = () => this.search();
  }

  private async buildPages(): Promise<void> {
    const pdf = this.pdf;
    if (!pdf) return;
    const revision = ++this.layoutRevision;
    const workspace = this.root.querySelector<HTMLElement>('#workspace')!;
    const thumbnails = this.root.querySelector('#thumbnail-list')!;
    const pages = document.createDocumentFragment();
    const thumbs = document.createDocumentFragment();
    for (let index = 0; index < pdf.numPages; index++) {
      const page = await pdf.getPage(index + 1);
      if (revision !== this.layoutRevision) return;
      const viewport = page.getViewport({ scale: this.zoom });
      const wrapper = document.createElement('div'); wrapper.className = 'page-wrapper'; wrapper.dataset.page = String(index); wrapper.style.width = `${viewport.width}px`; wrapper.style.height = `${viewport.height}px`;
      this.pageViews.set(wrapper, page);
      wrapper.innerHTML = `<canvas></canvas><div class="source-layer"></div><div class="text-layer"></div><div class="form-layer"></div><div class="object-layer"></div><div class="page-placeholder">${this.pageLabel(index + 1)}</div>`;
      const previous = this.pageElement(index);
      const previousCanvas = previous?.querySelector('canvas');
      if (previousCanvas && !previous?.querySelector('.page-placeholder') &&
          previous?.style.width === wrapper.style.width && previous.style.height === wrapper.style.height) {
        const canvas = wrapper.querySelector('canvas')!;
        canvas.width = previousCanvas.width;
        canvas.height = previousCanvas.height;
        canvas.style.width = previousCanvas.style.width;
        canvas.style.height = previousCanvas.style.height;
        canvas.getContext('2d')?.drawImage(previousCanvas, 0, 0);
        wrapper.querySelector('.page-placeholder')?.remove();
      }
      wrapper.onclick = event => this.pageClick(event, page, index); pages.append(wrapper);
      const thumb = document.createElement('button'); thumb.className = 'thumbnail'; thumb.dataset.page = String(index); thumb.draggable = true; thumb.innerHTML = `<canvas></canvas><span>${index + 1}</span>`; thumb.onclick = () => this.goToPage(index);
      thumb.ondragstart = event => event.dataTransfer?.setData('text/page-index', String(index)); thumb.ondragover = event => event.preventDefault(); thumb.ondrop = event => { event.preventDefault(); const from = Number(event.dataTransfer?.getData('text/page-index')); if (Number.isInteger(from) && from !== index) this.commit({ kind: 'movePage', from, to: index }, this.tr('Move page', 'ページを移動')); };
      thumbs.append(thumb);
    }
    const scrollTop = workspace.scrollTop;
    this.observer?.disconnect();
    workspace.querySelector('#page-stack')!.replaceChildren(pages);
    thumbnails.replaceChildren(thumbs);
    this.rendered.clear();
    workspace.scrollTop = scrollTop;
    this.positionInlineText();
    this.observer = new IntersectionObserver(entries => entries.forEach(entry => {
      if (entry.isIntersecting && revision === this.layoutRevision) {
        void this.renderPage(Number((entry.target as HTMLElement).dataset.page)).catch(error => {
          if (revision === this.layoutRevision) this.toast(String(error), true);
        });
      }
    }), { root: workspace, rootMargin: '600px' });
    this.root.querySelectorAll('.page-wrapper').forEach(page => this.observer!.observe(page));
    workspace.onscroll = () => this.trackPage();
    this.currentPage = Math.min(this.currentPage, pdf.numPages - 1);
    this.updatePageStatus();
  }

  private async renderPage(index: number): Promise<void> {
    if (!this.pdf || this.rendered.has(index)) return;
    const revision = this.layoutRevision;
    this.rendered.add(index);
    const page = await this.pdf.getPage(index + 1);
    const wrapper = this.pageElement(index);
    if (!wrapper || revision !== this.layoutRevision) return;
    const viewport = page.getViewport({ scale: this.zoom }); const canvas = document.createElement('canvas'); const quality = this.config?.renderQuality ?? 1.5;
    canvas.width = Math.floor(viewport.width * quality); canvas.height = Math.floor(viewport.height * quality); canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport, transform: quality === 1 ? undefined : [quality, 0, 0, quality, 0, 0] }).promise;
    if (revision !== this.layoutRevision) return;
    wrapper.querySelector('canvas')?.replaceWith(canvas);
    wrapper.querySelector('.page-placeholder')?.remove();
    const sourceIndex = this.sourcePages ? this.sourcePages[index] : index;
    const source = sourceIndex != null ? await this.originalPdf?.getPage(sourceIndex + 1) : undefined;
    if (revision !== this.layoutRevision) return;
    const sourceKey = source ? String(sourceIndex) : `page-${index}`;
    await this.renderTextLayer(source ?? page, index, sourceKey, page);
    if (revision !== this.layoutRevision) return;
    await this.renderSourceObjects(source ?? page, index, sourceKey, page);
    if (revision !== this.layoutRevision) return;
    await this.renderForms(page, index);
    if (revision !== this.layoutRevision) return;
    this.renderOverlay(index);
    if (index < 20) void this.renderThumbnail(page, index);
  }

  private async renderTextLayer(page: PDFPageProxy, index: number, sourceKey: string, displayPage: PDFPageProxy): Promise<void> {
    const layer = this.pageElement(index)?.querySelector<HTMLDivElement>('.text-layer'); if (!layer) return; layer.innerHTML = '';
    await page.getOperatorList();
    const content = await page.getTextContent();
    for (const raw of content.items) {
      if (!('str' in raw) || !raw.str.trim()) continue;
      const item = raw;
      const [a, b, c, d, x, y] = item.transform as [number, number, number, number, number, number];
      const height = Math.max(1, Math.hypot(c, d));
      const font = page.commonObjs.has(item.fontName) ? page.commonObjs.get(item.fontName) as RenderedFont : undefined;
      const fontFamily = font?.name ?? content.styles[item.fontName]?.fontFamily;
      if (font && fontFamily) this.renderedFonts.set(fontFamily, font);
      const object: PdfObject = {
        id: `text-${sourceKey}-${x}-${y}-${item.str.slice(0, 12)}`,
        pageIndex: index, type: 'text', x, y, width: Math.max(item.width, 1), height,
        rotation: Math.atan2(b, a) * 180 / Math.PI, opacity: 1, editable: true,
        source: 'existing', text: item.str, fontSize: height, fontFamily, color: '#000000',
      };
      if (this.objects.has(object.id) || this.removedIds.has(object.id)) continue;
      const span = document.createElement('span'); span.textContent = item.str; span.className = 'pdf-text'; span.title = this.locale === 'ja' ? 'ダブルクリックで編集' : 'Double-click to edit';
      span.dataset.object = JSON.stringify(object);
      span.dataset.sourceId = object.id;
      this.positionOnPage(span, object, displayPage); span.style.fontSize = `${height * this.zoom}px`;
      span.ondblclick = event => this.startInlineText(object, event);
      layer.append(span);
    }
  }

  private async renderForms(page: PDFPageProxy, index: number): Promise<void> {
    const layer = this.pageElement(index)?.querySelector<HTMLDivElement>('.form-layer'); if (!layer) return; layer.innerHTML = '';
    for (const annotation of await page.getAnnotations({ intent: 'display' })) {
      const a = annotation as any; if (!a.fieldName || !a.rect) continue;
      const [x1, y1, x2, y2] = a.rect; const element = document.createElement('input'); element.className = 'pdf-form'; element.type = a.checkBox || a.radioButton ? 'checkbox' : 'text';
      if (element.type === 'checkbox') element.checked = !!a.fieldValue; else element.value = a.fieldValue ?? '';
      this.position(element, { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } as PdfObject, page.getViewport({ scale: 1 }).height);
      element.onchange = () => this.commit({ kind: 'formValue', name: a.fieldName, value: element.type === 'checkbox' ? element.checked : element.value }, this.tr('Edit form', 'フォームを編集')); layer.append(element);
    }
  }

  private async renderSourceObjects(page: PDFPageProxy, index: number, sourceKey: string, displayPage: PDFPageProxy): Promise<void> {
    const layer = this.pageElement(index)?.querySelector<HTMLDivElement>('.source-layer'); if (!layer) return; layer.innerHTML = '';
    const list = await page.getOperatorList(); let matrix = [1, 0, 0, 1, 0, 0]; const stack: number[][] = [];
    const multiply = (a: number[], b: number[]) => [a[0]! * b[0]! + a[2]! * b[1]!, a[1]! * b[0]! + a[3]! * b[1]!, a[0]! * b[2]! + a[2]! * b[3]!, a[1]! * b[2]! + a[3]! * b[3]!, a[0]! * b[4]! + a[2]! * b[5]! + a[4]!, a[1]! * b[4]! + a[3]! * b[5]! + a[5]!];
    const viewport = displayPage.getViewport({ scale: this.zoom });
    const paintPath = new Set<number>([pdfjs.OPS.stroke, pdfjs.OPS.closeStroke, pdfjs.OPS.fill, pdfjs.OPS.eoFill, pdfjs.OPS.fillStroke, pdfjs.OPS.eoFillStroke, pdfjs.OPS.closeFillStroke, pdfjs.OPS.closeEOFillStroke]);
    const pathHits: Array<{ element: HTMLButtonElement; area: number }> = [];
    let pendingPath: PdfObject | undefined;
    for (let position = 0; position < list.fnArray.length; position++) {
      const fn = list.fnArray[position]; const args = list.argsArray[position] as any[] | null;
      if (fn === pdfjs.OPS.save || fn === pdfjs.OPS.paintFormXObjectBegin) {
        stack.push(matrix);
        if (fn === pdfjs.OPS.paintFormXObjectBegin && args?.[0]?.length === 6) matrix = multiply(matrix, args[0]);
      }
      else if (fn === pdfjs.OPS.restore || fn === pdfjs.OPS.paintFormXObjectEnd) matrix = stack.pop() ?? matrix;
      else if (fn === pdfjs.OPS.transform && args && args.length >= 6) matrix = multiply(matrix, args as number[]);
      else if (fn === pdfjs.OPS.constructPath && args?.[0] && args[1]) {
        pendingPath = this.readPath(index, sourceKey, position, matrix, args[0], args[1]);
      }
      else if (fn === pdfjs.OPS.endPath) pendingPath = undefined;
      else if (fn !== undefined && paintPath.has(fn)) {
        const object = pendingPath;
        pendingPath = undefined;
        if (!object || this.objects.has(object.id) || this.removedIds.has(object.id)) continue;
        const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([object.x, object.y, object.x + object.width, object.y + object.height]);
        const width = Math.abs(x2! - x1!);
        const height = Math.abs(y2! - y1!);
        const hit = document.createElement('button');
        hit.className = 'source-object source-path';
        hit.dataset.sourceId = object.id;
        hit.title = this.locale === 'ja' ? '図形を選択' : 'Select shape';
        hit.setAttribute('aria-label', hit.title);
        hit.style.left = `${Math.min(x1!, x2!) - Math.max(0, 8 - width) / 2}px`;
        hit.style.top = `${Math.min(y1!, y2!) - Math.max(0, 8 - height) / 2}px`;
        hit.style.width = `${Math.max(8, width)}px`;
        hit.style.height = `${Math.max(8, height)}px`;
        hit.onclick = event => { event.stopPropagation(); this.selectExisting(object); };
        pathHits.push({ element: hit, area: Math.max(8, width) * Math.max(8, height) });
      }
    }
    pathHits.sort((a, b) => b.area - a.area).forEach(({ element }) => layer.append(element));
  }

  private readPath(pageIndex: number, sourceKey: string, position: number, matrix: number[], commands: number[], coordinates: number[]): PdfObject | undefined {
    const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number];
    let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
    const include = (x: number, y: number) => {
      const px = a * x + c * y + e;
      const py = b * x + d * y + f;
      left = Math.min(left, px); right = Math.max(right, px);
      bottom = Math.min(bottom, py); top = Math.max(top, py);
    };
    let offset = 0;
    for (const command of commands) {
      if (command === pdfjs.OPS.rectangle) {
        const [x, y, width, height] = coordinates.slice(offset, offset + 4) as [number, number, number, number];
        include(x, y); include(x + width, y); include(x, y + height); include(x + width, y + height);
        offset += 4;
      } else {
        const pairs = command === pdfjs.OPS.curveTo ? 3 : command === pdfjs.OPS.curveTo2 || command === pdfjs.OPS.curveTo3 ? 2 : command === pdfjs.OPS.closePath ? 0 : 1;
        for (let pair = 0; pair < pairs; pair++) {
          include(coordinates[offset++]!, coordinates[offset++]!);
        }
      }
    }
    if (![left, bottom, right, top].every(Number.isFinite)) return undefined;
    const editable = commands.length === 1 && commands[0] === pdfjs.OPS.rectangle && b === 0 && c === 0;
    return { id: `path-${sourceKey}-${position}`, pageIndex, type: 'rectangle', x: left, y: bottom, width: right - left, height: top - bottom, rotation: 0, opacity: 1, source: 'existing', editable, fillColor: '#ffffff', strokeColor: '#000000', strokeWidth: 1 };
  }

  private async renderThumbnail(page: PDFPageProxy, index: number): Promise<void> {
    const canvas = this.root.querySelector<HTMLCanvasElement>(`.thumbnail[data-page="${index}"] canvas`); if (!canvas) return;
    const base = page.getViewport({ scale: 1 }); const scale = Math.min(110 / base.width, 140 / base.height); const viewport = page.getViewport({ scale }); canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
  }

  private renderAllOverlays(): void { this.root.querySelectorAll<HTMLElement>('.object-layer').forEach(layer => this.renderOverlay(Number(layer.closest<HTMLElement>('.page-wrapper')?.dataset.page))); }
  private renderOverlay(index: number): void {
    const wrapper = this.pageElement(index); const layer = wrapper?.querySelector<HTMLDivElement>('.object-layer'); if (!layer || !this.pdf) return; layer.innerHTML = '';
    const page = this.pageViews.get(wrapper!);
    if (!page) return;
    [...this.objects.values()].filter(object => object.pageIndex === index && isInsertTool(object.type)).sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0)).forEach(object => {
      if (isSegment(object)) {
        layer.append(this.renderSegmentControls(page, object));
        return;
      }
      const element = document.createElement('div'); element.className = `pdf-object object-${object.type}${object.id === this.selected ? ' selected' : ''}`; element.dataset.id = object.id;
      this.positionOnPage(element, object, page);
      element.style.setProperty('height', element.style.height, 'important');
      element.onpointerdown = event => this.objectPointerDown(event, object);
      element.onclick = event => {
        if (this.tool !== selectionToolFor(object.type) || object.type === 'text') return;
        event.stopPropagation();
        this.select(object.id);
      };
      if (object.type === 'text') {
        const text = document.createElement('span');
        text.className = 'pdf-text';
        text.textContent = object.text ?? '';
        text.style.inset = '0';
        text.style.fontSize = `${(object.fontSize ?? 14) * this.zoom}px`;
        text.ondblclick = event => this.startInlineText(object, event);
        element.append(text);
      }
      if (hasCornerHandles(object) && object.editable && this.selected === object.id) {
        this.appendResizeHandles(element, page, object);
      }
      layer.append(element);
    });
  }

  private appendResizeHandles(element: HTMLElement, page: PDFPageProxy, object: PdfObject): void {
    const viewport = page.getViewport({ scale: this.zoom });
    const [x1, y1, x2, y2] = viewport.convertToViewportRectangle([
      object.x, object.y, object.x + object.width, object.y + object.height,
    ]) as [number, number, number, number];
    for (const [vertical, horizontal] of [['top', 'left'], ['top', 'right'], ['bottom', 'left'], ['bottom', 'right']] as const) {
      const screenX = horizontal === 'left' ? Math.min(x1, x2) : Math.max(x1, x2);
      const screenY = vertical === 'top' ? Math.min(y1, y2) : Math.max(y1, y2);
      const [pdfX, pdfY] = viewport.convertToPdfPoint(screenX, screenY) as [number, number];
      const corner = { minX: pdfX < object.x + object.width / 2, minY: pdfY < object.y + object.height / 2 };
      const handle = document.createElement('div');
      handle.className = 'shape-resize-handle';
      handle.style.left = horizontal === 'left' ? '0%' : '100%';
      handle.style.top = vertical === 'top' ? '0%' : '100%';
      handle.style.cursor = (vertical === 'top') === (horizontal === 'left') ? 'nwse-resize' : 'nesw-resize';
      handle.onpointerdown = event => this.objectPointerDown(event, object, corner);
      element.append(handle);
    }
  }

  private renderSegmentControls(page: PDFPageProxy, object: PdfObject): HTMLElement {
    const viewport = page.getViewport({ scale: this.zoom });
    const [x1, y1] = viewport.convertToViewportPoint(object.x, object.y) as [number, number];
    const [x2, y2] = viewport.convertToViewportPoint(object.x + object.width, object.y + object.height) as [number, number];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const controls = document.createElement('div');
    controls.className = 'segment-controls';
    if (this.draggingSegment === object.id) controls.classList.add('dragging-segment');
    if (object.type === 'arrow') controls.classList.add('arrow-segment');
    controls.onclick = event => event.stopPropagation();

    const body = document.createElement('div');
    body.className = 'segment-body';
    body.style.left = `${x1}px`;
    body.style.top = `${y1}px`;
    body.style.width = `${Math.max(1, Math.hypot(dx, dy))}px`;
    body.style.transform = `translateY(-50%) rotate(${Math.atan2(dy, dx)}rad)`;
    body.title = this.locale === 'ja' ? 'ドラッグして線全体を移動' : 'Drag to move the entire line';
    body.onpointerdown = event => this.objectPointerDown(event, object);
    body.onclick = () => this.select(object.id);
    controls.append(body);

    if (this.selected === object.id) {
      for (const endpoint of ['start', 'end'] as const) {
        const handle = document.createElement('div');
        handle.className = 'segment-handle';
        handle.style.left = `${endpoint === 'start' ? x1 : x2}px`;
        handle.style.top = `${endpoint === 'start' ? y1 : y2}px`;
        handle.title = endpoint === 'start'
          ? (this.locale === 'ja' ? '始点をドラッグ' : 'Drag start point')
          : (this.locale === 'ja' ? '終点をドラッグ' : 'Drag end point');
        handle.onpointerdown = event => this.objectPointerDown(event, object, endpoint);
        controls.append(handle);
      }
    }
    return controls;
  }

  private position(element: HTMLElement, object: PdfObject, pageHeight: number): void {
    element.style.left = `${object.x * this.zoom}px`; element.style.top = `${(pageHeight - object.y - object.height) * this.zoom}px`; element.style.width = `${Math.max(object.width * this.zoom, 4)}px`; element.style.height = `${Math.max(object.height * this.zoom, 4)}px`;
  }

  private positionOnPage(
    element: HTMLElement,
    bounds: Pick<PdfObject, 'x' | 'y' | 'width' | 'height' | 'textTopLeft'> & Partial<Pick<PdfObject, 'rotation'>>,
    page: PDFPageProxy,
  ): void {
    const { x, y, width, height } = bounds;
    const viewport = page.getViewport({ scale: this.zoom });
    const corners = bounds.textTopLeft
      ? this.textFrameCorners(x, y, width, height, bounds.rotation ?? 0).map(([px, py]) => viewport.convertToViewportPoint(px, py))
      : [viewport.convertToViewportPoint(x, y), viewport.convertToViewportPoint(x + width, y + height)];
    const xs = corners.map(point => point[0]!);
    const ys = corners.map(point => point[1]!);
    const x1 = Math.min(...xs);
    const x2 = Math.max(...xs);
    const y1 = Math.min(...ys);
    const y2 = Math.max(...ys);
    element.style.left = `${Math.min(x1!, x2!)}px`;
    element.style.top = `${Math.min(y1!, y2!)}px`;
    element.style.width = `${Math.max(Math.abs(x2! - x1!), 4)}px`;
    element.style.height = `${Math.max(Math.abs(y2! - y1!), 4)}px`;
  }

  private textFrameCorners(x: number, y: number, width: number, height: number, rotation: number): [number, number][] {
    const angle = rotation * Math.PI / 180;
    const rightX = width * Math.cos(angle);
    const rightY = width * Math.sin(angle);
    const downX = height * Math.sin(angle);
    const downY = -height * Math.cos(angle);
    return [[x, y], [x + rightX, y + rightY], [x + downX, y + downY],
      [x + rightX + downX, y + rightY + downY]];
  }

  private pageClick(event: MouseEvent, page: PDFPageProxy, index: number): void {
    if ((event.target as HTMLElement).closest('.pdf-object,.pdf-text,.pdf-form,.segment-controls')) return;
    if (isSelectionTool(this.tool)) { this.select(undefined); return; }
    const rect = this.pageElement(index)!.getBoundingClientRect();
    const [x, y] = page.getViewport({ scale: this.zoom }).convertToPdfPoint(event.clientX - rect.left, event.clientY - rect.top) as [number, number];
    if (this.tool === 'text') {
      if (!this.awaitingTextInput) {
        this.awaitingTextInput = true;
        vscode.postMessage({
          type: 'inputObjectText',
          placement: { pageIndex: index, x, y, rotation: ((page.rotate % 360) + 360) % 360 },
        });
      }
      return;
    }
    this.addObject({ pageIndex: index, type: this.tool, x, y: y - 70, width: 120, height: 70, strokeColor: '#000000' });
  }

  private addObject(partial: Partial<PdfObject> & Pick<PdfObject, 'x' | 'y' | 'width' | 'height'> & { type: InsertTool }, fitText = false): void {
    const object: PdfObject = { pageIndex: this.currentPage, rotation: 0, opacity: 1, editable: true, color: '#111111', fontSize: 14, strokeWidth: 1, ...partial, id: crypto.randomUUID(), source: 'added', originalBounds: undefined };
    this.commit({ kind: 'addObject', object, fitText }, this.tr(`Add ${this.objectLabel(object.type)}`, `${this.objectLabel(object.type)}を追加`));
    this.setTool(selectionToolFor(object.type));
    this.select(object.id);
  }

  private selectExisting(object: PdfObject): void {
    if (this.tool === selectionToolFor(object.type)) this.select(object.id, object);
  }

  private select(id?: string, source?: PdfObject): void {
    if (this.inlineText && this.inlineText.id !== id) this.finishInlineText();
    this.selected = id;
    this.selectedSource = source;
    this.root.classList.toggle('has-selection', id !== undefined);
    this.root.querySelectorAll('[data-source-id]').forEach(target => {
      target.classList.toggle('source-selected', target.getAttribute('data-source-id') === source?.id);
    });
    this.renderAllOverlays();
    this.renderProperties();
  }

  private get selectedObject(): PdfObject | undefined {
    return this.selected ? this.objects.get(this.selected) ?? this.selectedSource : undefined;
  }

  private startInlineText(object: PdfObject, event: MouseEvent): void {
    if (this.tool !== 'select-text' || !object.editable) return;
    event.preventDefault();
    event.stopPropagation();
    const hit = event.currentTarget as HTMLElement;
    const caret = document.caretRangeFromPoint(event.clientX, event.clientY);
    const text = object.text ?? '';
    const offset = caret && hit.contains(caret.startContainer) ? Math.min(text.length, caret.startOffset) : text.length;

    this.finishInlineText();
    this.select(object.id, object.source === 'existing' ? object : undefined);
    const input = document.createElement('textarea');
    input.className = 'inline-pdf-text';
    input.setAttribute('aria-label', this.locale === 'ja' ? 'PDF の文字を編集' : 'Edit PDF text');
    input.value = text;
    input.spellcheck = false;
    input.rows = 1;
    input.wrap = 'off';
    let composing = false;
    this.inlineText = { id: object.id, input };
    input.oninput = () => this.positionInlineText();
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => {
      composing = false;
      this.positionInlineText();
    });
    input.onblur = () => { if (this.inlineText?.input === input) this.finishInlineText(); };
    input.onkeydown = event => {
      if (composing || event.isComposing || event.keyCode === 229) {
        event.stopPropagation();
        return;
      }
      if (event.key === 'Escape' || (event.key === 'Enter' && !event.shiftKey)) {
        event.preventDefault();
        event.stopPropagation();
        this.finishInlineText(event.key === 'Enter');
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        this.finishInlineText();
        vscode.postMessage({ type: 'save' });
      }
    };
    this.root.querySelector('#workspace')!.append(input);
    this.positionInlineText();
    input.focus({ preventScroll: true });
    input.setSelectionRange(offset, offset);
  }

  private finishInlineText(commit = true): void {
    const editor = this.inlineText;
    if (!editor) return;
    this.inlineText = undefined;
    if (commit && this.selected === editor.id) {
      this.updateSelected('text', editor.input.value);
      const property = this.root.querySelector<HTMLInputElement>('#property-content [data-property="text"]');
      if (property) property.value = editor.input.value;
    }
    editor.input.remove();
  }

  private positionInlineText(): void {
    const editor = this.inlineText;
    const object = this.selectedObject;
    if (!editor || !object) return;
    const wrapper = this.pageElement(object.pageIndex);
    const page = wrapper && this.pageViews.get(wrapper);
    if (!wrapper || !page) return;
    const workspace = this.root.querySelector<HTMLElement>('#workspace')!;
    const bounds = workspace.getBoundingClientRect();
    const pageBounds = wrapper.getBoundingClientRect();
    const input = editor.input;
    this.positionOnPage(input, object, page);
    const pageLeft = parseFloat(input.style.left);
    const pageTop = parseFloat(input.style.top);
    const objectWidth = parseFloat(input.style.width);
    const objectHeight = parseFloat(input.style.height);
    input.style.left = `${pageLeft + pageBounds.left - bounds.left + workspace.scrollLeft}px`;
    input.style.top = `${pageTop + pageBounds.top - bounds.top + workspace.scrollTop}px`;
    const fontSize = (object.fontSize ?? 14) * this.zoom;
    input.style.fontSize = `${fontSize}px`;
    const font = object.fontFamily ? this.renderedFonts.get(object.fontFamily) : undefined;
    const family = object.fontFamily?.replace(/^[A-Z]{6}\+/, '') ?? 'Helvetica';
    const fallback = font?.fallbackName ?? (family.startsWith('Courier') ? 'monospace' : family.startsWith('Times') ? 'serif' : 'sans-serif');
    const embeddedFamily = font?.loadedName && !font.missingFile ? `${JSON.stringify(font.loadedName)}, ` : '';
    input.style.fontFamily = font?.systemFontInfo?.css ?? `${embeddedFamily}${JSON.stringify(family)}, ${fallback}`;
    input.style.fontWeight = font?.black ? '900' : font?.bold || /bold/i.test(family) ? 'bold' : 'normal';
    input.style.fontStyle = font?.italic || /italic|oblique/i.test(family) ? 'italic' : 'normal';
    input.style.color = object.color ?? '#111';
    const lines = input.value.split('\n');
    this.inlineTextMetrics ??= document.createElement('canvas').getContext('2d') ?? undefined;
    const metrics = this.inlineTextMetrics;
    let textWidth = 0;
    if (metrics) {
      metrics.font = `${input.style.fontStyle} ${input.style.fontWeight} ${fontSize}px ${input.style.fontFamily}`;
      for (const line of lines) textWidth = Math.max(textWidth, metrics.measureText(line).width);
    }
    const availableWidth = Math.max(4, pageBounds.width - pageLeft);
    const desiredWidth = Math.max(fontSize, metrics ? Math.ceil(textWidth) + 4 : objectWidth);
    input.style.width = `${Math.min(availableWidth, desiredWidth)}px`;
    const lineHeight = Math.ceil(fontSize * 1.2);
    const availableHeight = Math.max(lineHeight + 2, pageBounds.height - pageTop);
    input.style.height = `${Math.min(availableHeight, Math.max(objectHeight, lineHeight * lines.length + 2))}px`;
  }

  private renderProperties(): void {
    const panel = this.root.querySelector<HTMLDivElement>('#property-content')!; const object = this.selectedObject; const l = labels[this.locale];
    if (!object) { panel.innerHTML = `<p class="muted">${l.noSelection}</p>`; return; }
    if (!object.editable) {
      panel.textContent = this.locale === 'ja' ? '既存の図形を選択中。この形状は表示のみ対応しています。' : 'Existing shape selected. This shape is read-only.';
      return;
    }
    const field = (name: keyof PdfObject, label: string, type = 'number', value: unknown = object[name]) => {
      const safeValue = String(value ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
      return `<label>${label}<input data-property="${name}" type="${type}" value="${safeValue}"></label>`;
    };
    panel.innerHTML = `<div class="type-badge">${this.objectLabel(object.type)}${object.source === 'existing' ? ' · PDF' : ''}</div>
      ${object.type === 'text' ? field('text', l.text, 'text') + field('fontFamily', this.tr('Font', 'フォント'), 'text') + field('fontSize', this.tr('Size', 'サイズ')) + field('color', this.tr('Color', '文字色'), 'color') + field('characterSpacing', this.tr('Spacing', '文字間隔')) : ''}
      ${object.type !== 'text' ? field('fillColor', this.tr('Fill', '塗りつぶし'), 'color', object.fillColor ?? '#ffffff') + field('strokeColor', this.tr('Stroke', '線色'), 'color', object.strokeColor ?? '#000000') + field('strokeWidth', this.tr('Line width', '線幅')) : ''}
      ${field('x', 'X')}${field('y', 'Y')}${field('width', this.tr('Width', '幅'))}${field('height', this.tr('Height', '高さ'))}${field('rotation', this.tr('Rotation', '回転'))}${field('opacity', this.tr('Opacity', '不透明度'), 'number')}
      <div class="property-actions"><button data-prop-action="duplicate">${l.copy}</button><button data-prop-action="front">${l.front}</button><button data-prop-action="back">${l.back}</button><button class="danger" data-prop-action="delete">${l.delete}</button></div>`;
    panel.querySelectorAll<HTMLInputElement>('[data-property]').forEach(input => {
      input.oninput = () => {
        if (input.type === 'number' && (input.value === '' || !Number.isFinite(input.valueAsNumber))) return;
        this.updateSelected(input.dataset.property as keyof PdfObject, input.type === 'number' ? input.valueAsNumber : input.value);
      };
    });
    panel.querySelectorAll<HTMLButtonElement>('[data-prop-action]').forEach(button => button.onclick = () => this.propertyAction(button.dataset.propAction!));
  }

  private updateSelected(key: keyof PdfObject, value: unknown): void {
    const object = this.selectedObject;
    if (!object?.editable || object[key] === value) return;
    const originalBounds = object.originalBounds ?? (object.source === 'existing'
      ? { x: object.x, y: object.y, width: object.width, height: object.height } : undefined);
    const updated = { ...object, originalBounds, [key]: value };
    const fitText = object.type === 'text' && (key === 'text' || key === 'fontSize' || key === 'fontFamily');
    this.commit({ kind: 'updateObject', id: object.id, pageIndex: object.pageIndex, patch: updated, fitText }, this.tr('Edit object properties', 'オブジェクトのプロパティを編集'));
  }

  private propertyAction(action: string): void {
    const object = this.selectedObject; if (!object?.editable || !isInsertTool(object.type)) return;
    if (action === 'delete') { this.select(undefined); this.commit({ kind: 'removeObject', id: object.id, pageIndex: object.pageIndex, object }, this.tr('Delete object', 'オブジェクトを削除')); }
    else if (action === 'duplicate') { this.addObject({ ...object, type: object.type, x: object.x + 10, y: object.y - 10 }); }
    else this.updateSelected('zIndex', (object.zIndex ?? 0) + (action === 'front' ? 1 : -1));
  }

  private objectPointerDown(event: PointerEvent, object: PdfObject, handle?: SegmentEndpoint | ResizeCorner): void {
    if (event.button !== 0 || this.tool !== selectionToolFor(object.type)) return;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const wrapper = this.pageElement(object.pageIndex);
    const page = wrapper && this.pageViews.get(wrapper);
    if (!wrapper || !page) return;
    event.preventDefault();
    event.stopPropagation();
    if (object.type !== 'text' && !isSegment(object) && !hasCornerHandles(object)) this.select(object.id);
    const viewport = page.getViewport({ scale: this.zoom });
    const [startX, startY] = viewport.convertToPdfPoint(event.clientX, event.clientY) as [number, number];
    const endpoint = typeof handle === 'string' ? handle : undefined;
    const explicitCorner = typeof handle === 'object' ? handle : undefined;
    let corner = explicitCorner ?? (!isSegment(object) && !hasCornerHandles(object) &&
      event.clientX > rect.right - 12 && event.clientY > rect.bottom - 12 ? { minX: false, minY: true } : undefined);
    const resizingText = object.type === 'text' && corner !== undefined;
    if (resizingText && !object.textTopLeft) {
      const pageRect = wrapper.getBoundingClientRect();
      const [right, bottom] = viewport.convertToPdfPoint(rect.right - pageRect.left, rect.bottom - pageRect.top) as [number, number];
      corner = { minX: right < object.x + object.width / 2, minY: bottom < object.y + object.height / 2 };
    }
    if (explicitCorner) {
      this.root.style.setProperty('--shape-resize-cursor', (event.currentTarget as HTMLElement).style.cursor);
      this.root.classList.add('resizing-shape');
    }
    let updated: PdfObject | undefined;
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      const [x, y] = viewport.convertToPdfPoint(next.clientX, next.clientY) as [number, number];
      const dx = x - startX;
      const dy = y - startY;
      if (!updated && Math.hypot(dx, dy) < 1) return;
      if (this.selected !== object.id) this.select(object.id);
      if (endpoint) {
        const segment = moveSegmentEndpoint(object, endpoint, { x: dx, y: dy });
        if (segment === object) return;
        updated = { ...object, ...segment };
      } else if (resizingText && object.textTopLeft) {
        updated = { ...object, ...resizeAnchoredText(object, object.rotation, { x: dx, y: dy }) };
      } else if (corner) {
        const bounds = resizeFromCorner(object, corner, { x: dx, y: dy });
        updated = { ...object, ...bounds };
        if (resizingText && object.textBaselineOffset !== undefined) {
          updated.textBaselineOffset = object.textBaselineOffset + object.y - bounds.y;
        }
      } else {
        updated = { ...object, x: object.x + dx, y: object.y + dy };
      }
      if (isSegment(object)) this.draggingSegment = object.id;
      this.objects.set(object.id, updated);
      this.renderOverlay(object.pageIndex);
    };
    const finish = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      this.root.classList.remove('resizing-shape');
      this.draggingSegment = undefined;
      if (next.type === 'pointercancel') {
        this.objects.set(object.id, object);
        this.renderOverlay(object.pageIndex);
      } else if (updated) {
        if (isSegment(object) || hasCornerHandles(object) || resizingText) {
          // The drag rebuilds the handles, so the browser may dispatch the trailing click
          // to the page instead of the original handle.
          const suppressClick = (click: MouseEvent) => click.stopImmediatePropagation();
          window.addEventListener('click', suppressClick, { capture: true, once: true });
          setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);
        }
        const label = endpoint ? this.tr('Move line endpoint', '端点を移動')
          : corner ? this.tr('Resize object', 'サイズを変更') : this.tr('Move object', 'オブジェクトを移動');
        this.commit({ kind: 'updateObject', id: object.id, pageIndex: object.pageIndex, patch: updated }, label);
        this.renderProperties();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }

  private commit(operation: PdfOperation, label: string): void { this.commitEdits([operation], label); }

  private commitEdits(operations: PdfOperation[], label: string): void {
    for (const operation of operations) {
      if (operation.kind === 'addObject') this.objects.set(operation.object.id, structuredClone(operation.object));
      else if (operation.kind === 'updateObject') this.objects.set(operation.id, { ...(this.objects.get(operation.id) ?? {}), ...operation.patch, id: operation.id, pageIndex: operation.pageIndex } as PdfObject);
      else if (operation.kind === 'removeObject') this.objects.delete(operation.id);
    }
    this.renderAllOverlays();
    this.setModified(true);
    vscode.postMessage({ type: 'edit', label, operations });
  }

  private async action(action: string): Promise<void> {
    if (action === 'save') vscode.postMessage({ type: 'save' }); else if (action === 'undo' || action === 'redo') vscode.postMessage({ type: 'hostCommand', command: action }); else if (action === 'find') this.toggleSearch(true); else if (action === 'closeSearch') this.toggleSearch(false);
    else if (action === 'zoomIn') this.setZoom(this.zoom + 0.25); else if (action === 'zoomOut') this.setZoom(this.zoom - 0.25); else if (action === 'addPage') this.commit({ kind: 'addPage', index: (this.pdf?.numPages ?? 1) }, labels[this.locale].addPage);
    else if (action === 'deletePage') this.commit({ kind: 'removePage', index: this.currentPage }, labels[this.locale].deletePage); else if (action === 'rotatePage') this.commit({ kind: 'rotatePage', index: this.currentPage, angle: 90 }, this.tr('Rotate page', 'ページを回転'));
    else if (action === 'duplicatePage') this.commit({ kind: 'duplicatePage', index: this.currentPage }, this.tr('Duplicate page', 'ページを複製')); else if (action === 'insertPdf') vscode.postMessage({ type: 'selectPdfToInsert' });
    else if (action === 'split') this.split(); else if (action === 'metadata') this.metadata(); else if (action === 'searchNext' || action === 'searchPrev') this.cycleSearch(action === 'searchNext' ? 1 : -1);
  }

  private async command(command: string, payload?: unknown): Promise<void> {
    if (command === 'zoomIn' || command === 'zoomOut' || command === 'find' || command === 'split' || command === 'metadata') await this.action(command);
    else if (command === 'insertPdfData') this.commit({ kind: 'insertPdf', index: this.currentPage + 1, data: String(payload) }, labels[this.locale].insert);
    else if (command === 'replaceAll') this.replaceAll();
    else if (command === 'flattenForms') this.commit({ kind: 'flattenForms' }, this.tr('Flatten forms', 'フォームを固定化'));
    else if (command === 'resizePage') { const value = prompt(this.tr('Page size: width,height (PDF points)', 'ページサイズ（幅,高さ、単位はポイント）'), '595.28,841.89'); if (value) { const [width, height] = value.split(',').map(Number); if (width && height) this.commit({ kind: 'resizePage', index: this.currentPage, width, height }, this.tr('Resize page', 'ページのサイズを変更')); } }
    else if (command === 'cropPage') { const value = prompt(this.tr('Crop box: x,y,width,height (PDF points)', '切り抜き範囲（X,Y,幅,高さ、単位はポイント）')); if (value) { const [x, y, width, height] = value.split(',').map(Number); if ([x,y,width,height].every(Number.isFinite) && width! > 0 && height! > 0) this.commit({ kind: 'cropPage', index: this.currentPage, x: x!, y: y!, width: width!, height: height! }, this.tr('Crop page', 'ページを切り抜く')); } }
  }

  private replaceAll(): void {
    const find = prompt(this.locale === 'ja' ? '検索文字列' : 'Find text'); if (!find) return; const replacement = prompt(this.locale === 'ja' ? '置換文字列' : 'Replace with'); if (replacement === null) return;
    const operations: PdfOperation[] = [];
    for (const element of this.root.querySelectorAll<HTMLElement>('.pdf-text')) {
      if (!(element.textContent ?? '').includes(find) || !element.dataset.object) continue; const object = JSON.parse(element.dataset.object) as PdfObject; object.text = (object.text ?? '').split(find).join(replacement); operations.push({ kind: 'updateObject', id: object.id, pageIndex: object.pageIndex, patch: object });
    }
    if (!operations.length) return this.toast(this.locale === 'ja' ? '一致するテキストがありません。' : 'No matching text.');
    this.commitEdits(operations, this.tr('Replace all text', '文字列を一括置換'));
    this.toast(this.tr(`Replaced ${operations.length} matches`, `${operations.length} 件を置換しました。`));
  }

  private setTool(tool: Tool, showSelectionMode = true): void {
    if (tool !== this.tool) this.select(undefined);
    this.tool = tool;
    this.root.classList.toggle('placing-text', tool === 'text');
    this.showSelectionMode = showSelectionMode && isSelectionTool(tool);
    this.root.dataset.selectionMode = isSelectionTool(tool) ? tool : '';
    const dropdown = this.root.querySelector<HTMLSelectElement>('#selection-mode')!;
    const modes = selectionLabels[this.locale];
    const summary = this.showSelectionMode
      ? (tool === 'select-text' ? modes.textSummary : modes.shapeSummary)
      : labels[this.locale].select;
    dropdown.options[0]!.textContent = summary;
    dropdown.value = '';
    this.root.querySelectorAll<HTMLElement>('[data-tool]').forEach(element => {
      element.classList.toggle('active', element.dataset.tool === tool);
    });
    this.storeViewState();
  }
  private storeViewState(): void {
    vscode.setState({ zoom: this.zoom, page: this.currentPage, tool: this.tool, showSelectionMode: this.showSelectionMode });
  }
  private setZoom(value: number): void { this.zoom = Math.max(0.25, Math.min(5, value)); this.root.querySelector('#zoom-status')!.textContent = `${Math.round(this.zoom * 100)}%`; this.storeViewState(); void this.buildPages(); }
  private fitWidth(): void { const workspace = this.root.querySelector<HTMLElement>('#workspace'); const page = this.pageElement(this.currentPage); if (workspace && page) this.setZoom(this.zoom * (workspace.clientWidth - 48) / page.clientWidth); }
  private fitPage(): void { const workspace = this.root.querySelector<HTMLElement>('#workspace'); const page = this.pageElement(this.currentPage); if (workspace && page) this.setZoom(this.zoom * Math.min((workspace.clientWidth - 48) / page.clientWidth, (workspace.clientHeight - 48) / page.clientHeight)); }
  private goToPage(index: number): void { this.currentPage = index; this.pageElement(index)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); this.updatePageStatus(); }
  private trackPage(): void { const workspace = this.root.querySelector<HTMLElement>('#workspace')!; let nearest = this.currentPage, distance = Infinity; this.root.querySelectorAll<HTMLElement>('.page-wrapper').forEach(page => { const d = Math.abs(page.offsetTop - workspace.scrollTop - 16); if (d < distance) { distance = d; nearest = Number(page.dataset.page); } }); if (nearest !== this.currentPage) { this.currentPage = nearest; this.updatePageStatus(); } }
  private updatePageStatus(): void {
    const current = this.currentPage + 1;
    const total = this.pdf?.numPages ?? 0;
    this.root.querySelector('#page-status')!.textContent = this.tr(`${this.pageLabel(current)} / ${total}`, `${current} / ${total} ページ`);
    this.root.querySelectorAll('.thumbnail').forEach(element => element.classList.toggle('active', Number((element as HTMLElement).dataset.page) === this.currentPage));
    this.storeViewState();
  }
  private pageElement(index: number): HTMLElement | null { return this.root.querySelector(`.page-wrapper[data-page="${index}"]`); }
  private setModified(value: boolean): void { const status = this.root.querySelector('#save-status'); if (status) status.textContent = value ? labels[this.locale].modified : labels[this.locale].saved; }

  private toggleSearch(show: boolean): void { const bar = this.root.querySelector('.searchbar')!; bar.classList.toggle('hidden', !show); if (show) this.root.querySelector<HTMLInputElement>('#search')!.focus(); else { this.root.querySelectorAll('.search-hit').forEach(value => value.classList.remove('search-hit')); } }
  private search(): void { const query = this.root.querySelector<HTMLInputElement>('#search')!.value.toLocaleLowerCase(); let count = 0; this.root.querySelectorAll<HTMLElement>('.pdf-text').forEach(element => { const hit = !!query && (element.textContent ?? '').toLocaleLowerCase().includes(query); element.classList.toggle('search-hit', hit); if (hit) count++; }); this.root.querySelector('#search-count')!.textContent = String(count); }
  private cycleSearch(direction: number): void { const hits = [...this.root.querySelectorAll<HTMLElement>('.search-hit')]; if (!hits.length) return; const current = hits.findIndex(value => value.classList.contains('current')); hits.forEach(value => value.classList.remove('current')); const next = hits[(current + direction + hits.length) % hits.length]!; next.classList.add('current'); next.scrollIntoView({ block: 'center' }); }

  private split(): void { const input = prompt(this.tr('Pages to extract (e.g. 1-3,5)', '抽出ページ（例: 1-3,5）')); if (!input || !this.pdf) return; const indices = this.parsePages(input, this.pdf.numPages); if (!indices.length) return this.toast(this.tr('No valid pages.', '有効なページが指定されていません。'), true); vscode.postMessage({ type: 'exportPages', pages: indices }); }
  private parsePages(value: string, max: number): number[] { const result = new Set<number>(); value.split(',').forEach(part => { const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part); if (!match) return; const start = Number(match[1]), end = Number(match[2] ?? match[1]); for (let page = Math.min(start, end); page <= Math.max(start, end); page++) if (page >= 1 && page <= max) result.add(page - 1); }); return [...result]; }
  private metadata(): void { const title = prompt(this.tr('Title', 'タイトル')); if (title === null) return; const author = prompt(this.tr('Author', '作成者')) ?? ''; const subject = prompt(this.tr('Subject', '件名')) ?? ''; const keywords = prompt(this.tr('Keywords (comma separated)', 'キーワード（カンマ区切り）')) ?? ''; vscode.postMessage({ type: 'metadata', patch: { title, author, subject, keywords } }); }
  private keydown(event: KeyboardEvent): void { if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); this.toggleSearch(true); } else if (event.key === 'Delete' && this.selected && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); this.propertyAction('delete'); } else if (event.key === 'Escape') { if (this.tool === 'text') this.setTool('select-text'); else this.select(undefined); } }
  private toast(message: string, error = false): void { const toast = this.root.querySelector<HTMLElement>('#toast'); if (!toast) { vscode.postMessage({ type: 'alert', level: error ? 'error' : 'info', message }); return; } toast.textContent = message; toast.className = `toast${error ? ' error' : ''}`; setTimeout(() => toast.classList.add('hidden'), 4000); }

  private installStyles(): void {
    if (document.querySelector('#pdf-editor-styles')) return; const style = document.createElement('style'); style.id = 'pdf-editor-styles'; style.textContent = `
      *{box-sizing:border-box}html,body,#app,.editor-shell{height:100%;margin:0;overflow:hidden;font:13px var(--vscode-font-family);color:var(--vscode-foreground);background:var(--vscode-editor-background)}button,select,input,textarea{font:inherit;color:var(--vscode-foreground);background:var(--vscode-input-background);border:1px solid var(--vscode-input-border,transparent);border-radius:2px}button{padding:5px 8px;cursor:pointer}button:hover,button.active{background:var(--vscode-toolbar-hoverBackground)}button.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}button.danger{color:var(--vscode-errorForeground)}.toolbar{height:42px;display:flex;align-items:center;gap:3px;padding:5px 8px;border-bottom:1px solid var(--vscode-panel-border)}.toolbar button{height:30px}.separator{height:22px;border-left:1px solid var(--vscode-panel-border);margin:0 4px}.spacer{flex:1}.menu{position:relative}.menu-items{display:none;position:absolute;z-index:50;top:100%;left:0;min-width:150px;padding:4px;background:var(--vscode-menu-background);box-shadow:0 3px 10px #0006}.menu:hover .menu-items{display:grid}.menu-items button{text-align:left}.searchbar{position:absolute;z-index:60;right:20px;top:45px;display:flex;padding:6px;gap:4px;background:var(--vscode-editorWidget-background);box-shadow:0 2px 12px #0008}.hidden{display:none!important}main{display:grid;grid-template-columns:145px minmax(300px,1fr) 235px;height:calc(100% - 68px)}aside{background:var(--vscode-sideBar-background);overflow:hidden;border-color:var(--vscode-panel-border)}.thumbnails{border-right:1px solid}.properties{border-left:1px solid;overflow:auto}.panel-title{padding:9px;font-weight:600;text-transform:uppercase;font-size:11px;border-bottom:1px solid var(--vscode-panel-border)}#thumbnail-list{height:calc(100% - 75px);overflow:auto;padding:8px}.thumbnail{display:flex;flex-direction:column;align-items:center;width:100%;margin-bottom:8px;padding:5px;background:transparent}.thumbnail.active{outline:2px solid var(--vscode-focusBorder)}.thumbnail canvas{max-width:110px;max-height:140px;background:white}.page-actions{display:flex;padding:4px;border-top:1px solid var(--vscode-panel-border)}.page-actions button{flex:1;padding:3px}.workspace{position:relative;overflow:auto;padding:24px;background:var(--vscode-editorGroupHeader-tabsBackground)}.page-wrapper{position:relative;margin:0 auto 24px;background:white;box-shadow:0 2px 12px #0007;user-select:none}.page-wrapper>canvas,.text-layer,.source-layer,.form-layer,.object-layer{position:absolute;inset:0}.page-placeholder{display:grid;place-items:center;height:100%;color:#777}.text-layer,.source-layer{overflow:hidden;pointer-events:none}.pdf-text{position:absolute;color:transparent;white-space:pre;line-height:1;transform-origin:left bottom;pointer-events:auto;cursor:text}.pdf-text::selection{background:#1683ff66;color:transparent}.pdf-text:hover{outline:1px dashed #1683ff88}.pdf-text.search-hit{background:#ffd90088}.pdf-text.search-hit.current{background:#ff8400aa}.source-object{position:absolute;pointer-events:auto;border:0;background:transparent}.source-object:hover{outline:2px dashed #1683ff;cursor:pointer}.form-layer{pointer-events:none}.pdf-form{position:absolute;pointer-events:auto;background:#fff;color:#111;border:1px solid #369}.pdf-object{position:absolute;border:1px solid #e44747;transform-origin:center;cursor:move;white-space:pre-wrap;overflow:hidden;background-size:contain!important;background-repeat:no-repeat!important;background-position:center!important;pointer-events:auto}.pdf-object.selected{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}.pdf-object.selected:after{content:'';position:absolute;right:-4px;bottom:-4px;width:8px;height:8px;background:var(--vscode-focusBorder)}.object-line,.object-arrow,.object-underline,.object-strikeout{height:2px!important;background:#e44747!important;border:0!important}.pdf-object svg{width:100%;height:100%}#property-content{padding:10px}.muted{color:var(--vscode-descriptionForeground);line-height:1.5}.type-badge{display:inline-block;padding:3px 6px;margin-bottom:10px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);border-radius:10px}label{display:grid;grid-template-columns:75px 1fr;align-items:center;gap:6px;margin:7px 0}label input,label textarea{width:100%;padding:4px}input[type=color]{height:26px;padding:1px}.property-actions{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:14px}footer{height:26px;display:flex;align-items:center;gap:18px;padding:0 9px;border-top:1px solid var(--vscode-panel-border);background:var(--vscode-statusBar-background);color:var(--vscode-statusBar-foreground)}footer button{border:0;background:transparent;padding:1px}.toast{position:absolute;z-index:100;left:50%;bottom:45px;transform:translateX(-50%);padding:9px 14px;background:var(--vscode-notifications-background);box-shadow:0 2px 12px #0008}.toast.error{border-left:3px solid var(--vscode-errorForeground)}.loading{height:100%;display:grid;place-items:center}.spinner{width:24px;height:24px;border:3px solid transparent;border-top-color:var(--vscode-progressBar-background);border-radius:50%;animation:spin 1s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}@media(max-width:800px){main{grid-template-columns:100px 1fr}.properties{display:none}.toolbar [data-tool=image],.toolbar .menu{display:none}}`;
    style.textContent += `
      .object-layer { pointer-events: none; }
      .object-layer .pdf-object { border: 0; }
      .object-layer .pdf-object:not(.selected):hover { outline: 1px dashed var(--vscode-focusBorder); }
      [data-selection-mode="select-text"] .pdf-object.object-text.selected::after {
        right: 0;
        bottom: 0;
        width: 12px;
        height: 12px;
        z-index: 1;
        cursor: nwse-resize;
        background: linear-gradient(var(--vscode-focusBorder), var(--vscode-focusBorder))
          bottom right / 8px 8px no-repeat;
      }
      .pdf-object.selected:is(.object-rectangle, .object-ellipse) { overflow: visible; outline: none; }
      .pdf-object.selected:is(.object-rectangle, .object-ellipse)::before {
        content: '';
        position: absolute;
        inset: -0.5px;
        pointer-events: none;
        --horizontal-dashes: repeating-linear-gradient(to right, #000 0 4px, #fff 4px 8px);
        --vertical-dashes: repeating-linear-gradient(to bottom, #000 0 4px, #fff 4px 8px);
        background:
          var(--horizontal-dashes) top / 100% 1px no-repeat,
          var(--horizontal-dashes) bottom / 100% 1px no-repeat,
          var(--vertical-dashes) left / 1px 100% no-repeat,
          var(--vertical-dashes) right / 1px 100% no-repeat;
      }
      .pdf-object.selected:is(.object-rectangle, .object-ellipse)::after { content: none; }
      .shape-resize-handle {
        position: absolute;
        z-index: 1;
        width: 10px;
        height: 10px;
        transform: translate(-50%, -50%);
        border: 1px solid #000;
        background: #fff;
        touch-action: none;
      }
      .resizing-shape, .resizing-shape * { cursor: var(--shape-resize-cursor) !important; }
      .toolbar { --main-tool-width: clamp(7.5em, 18%, 9em); }
      .toolbar > :is(.toolbar-dropdown, [data-tool="text"]) {
        flex: 0 0 var(--main-tool-width);
        min-inline-size: 0;
      }
      .toolbar-dropdown { position: relative; }
      .toolbar-dropdown > :is(#selection-mode, [data-menu="shape"]) {
        display: block;
        inline-size: 100%;
        height: 30px;
        padding-inline: 19px;
        text-align: center;
      }
      #selection-mode { appearance: none; text-align-last: center; cursor: pointer; }
      .toolbar-dropdown::after {
        content: '';
        position: absolute;
        top: calc(50% - 1px);
        inset-inline-end: 9px;
        width: 6px;
        height: 6px;
        border: solid currentColor;
        border-width: 0 1px 1px 0;
        transform: translateY(-50%) rotate(45deg);
        pointer-events: none;
      }
      .placing-text .page-wrapper { cursor: text; }
      .placing-text .pdf-form { pointer-events: none; }
      .shape-picker > .menu-items[hidden] { display: none; }
      .shape-picker > .menu-items:not([hidden]) { display: grid; }
      .segment-controls { position: absolute; inset: 0; pointer-events: none; }
      .segment-body, .segment-handle { position: absolute; }
      .segment-body {
        transform-origin: left center;
        height: 14px;
        cursor: move;
      }
      .segment-handle {
        z-index: 1;
        width: 12px;
        height: 12px;
        transform: translate(-50%, -50%);
        border: 2px solid var(--vscode-focusBorder, #007acc);
        border-radius: 50%;
        background: var(--vscode-editor-background, white);
        cursor: grab;
      }
      .dragging-segment .segment-handle { cursor: grabbing; }
      [data-selection-mode="select-shape"] .segment-body,
      [data-selection-mode="select-shape"] .segment-handle { pointer-events: auto; touch-action: none; }
      .dragging-segment .segment-body::before {
        content: '';
        position: absolute;
        inset: 50% 0 auto;
        border-top: 2px dashed var(--vscode-focusBorder, #007acc);
      }
      .dragging-segment.arrow-segment .segment-body::after {
        content: '';
        position: absolute;
        right: 0;
        top: calc(50% - 4px);
        width: 8px;
        height: 8px;
        border-top: 2px solid var(--vscode-focusBorder, #007acc);
        border-right: 2px solid var(--vscode-focusBorder, #007acc);
        transform: rotate(45deg);
      }
      .inline-pdf-text {
        position: absolute;
        z-index: 2;
        padding: 0;
        border: 0;
        outline: 1px solid var(--vscode-focusBorder);
        resize: none;
        overflow: hidden;
        scrollbar-width: none;
        background: white;
        line-height: 1.2;
        text-align: left;
        user-select: text;
      }
      .pdf-text, .source-object, .pdf-object { pointer-events: none; }
      .source-object { visibility: hidden; }
      [data-selection-mode="select-text"] .pdf-text,
      [data-selection-mode="select-text"] .pdf-object.object-text { pointer-events: auto; user-select: text; }
      [data-selection-mode="select-shape"] .source-object { visibility: visible; pointer-events: auto; }
      [data-selection-mode="select-shape"] .pdf-object:not(.object-text) { pointer-events: auto; }
      .source-selected { outline: 2px solid var(--vscode-focusBorder); }
      .source-path { padding: 0; }
      .source-path:hover { background: transparent; }
      @media (max-width: 800px) {
        .has-selection main { grid-template-columns: minmax(0, 1fr) min(235px, 45%); }
        .has-selection .thumbnails { display: none; }
        .has-selection .properties { display: block; }
      }
    `;
    document.head.append(style);
  }
}

new App();
