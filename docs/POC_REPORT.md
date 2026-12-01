# PoC report

## Result

PDF.js and pdf-lib can provide a fully local viewer plus additive/replacement editing, forms, page manipulation and standards-compatible serialization. The integration test reloads every generated PDF with pdf-lib.

## Confirmed

- PDF.js exposes text geometry and image paint operations suitable for GUI hit targets.
- pdf-lib preserves untouched source structures while adding content and manipulating pages.
- Japanese text can be embedded from a locally installed CJK font through fontkit.
- Custom Editor edit events provide native dirty state, Undo/Redo, Save and hot-exit backup.

## Boundary

Generic in-place rewriting of arbitrary nested content streams, shared resources and path operators requires a lower-level engine such as PDFium/WASM. The current adapter flattens replacements. Secure redaction and signed-PDF preservation must not be claimed for this adapter.
