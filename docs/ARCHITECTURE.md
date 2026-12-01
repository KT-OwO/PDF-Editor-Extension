# Architecture

The extension is split into four layers matching `PLAN.md`:

- Presentation: a CSP-restricted Webview using PDF.js, lazy page rendering, searchable text and editable overlays.
- Application: `CustomEditorProvider`, document lifecycle, VS Code undo/redo, hot-exit backup and validated message routing.
- Domain: engine-neutral object, operation, coordinate and metadata models.
- Infrastructure: pdf-lib persistence, file-system access and local system-font embedding.

The Webview never receives network permission. PDF bytes move only between VS Code's extension host and its Webview. Embedded PDF JavaScript and external links are not executed.

## Save model

Edits are immutable operations over the original PDF. Saving loads the source, applies page operations and graphical edits in order, serializes to a fresh byte array, then writes it through `workspace.fs`. The source is replaced only after serialization succeeds. VS Code stores the operation list for hot-exit recovery.

## Existing content

PDF.js identifies text runs and image paint operations for selection. Because pdf-lib does not rewrite arbitrary content-stream operators, changed existing content is flattened into replacement page content at save time. Unchanged streams and resources remain in the PDF. This is visually interoperable but is not secure redaction; sensitive-data removal requires a dedicated content-stream engine.

## Engine replacement

`PdfEngine` isolates persistence from the provider and UI. A future PDFium/WASM adapter can implement true operator-level text/path rewriting without changing the custom editor protocol.
