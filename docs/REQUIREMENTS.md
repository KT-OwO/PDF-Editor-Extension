# Requirements coverage

This implementation covers the `PLAN.md` initial-release scope with an offline Custom Editor.

| Area | Implemented capability |
|---|---|
| FR-001–008 | PDF.js rendering, lazy continuous pages, thumbnails, zoom/fit, navigation, selectable/copyable text and search |
| FR-101–113 | Text-run discovery, selection, replacement, deletion, movement, font/size/color/spacing model, rotation and duplication; local CJK system-font embedding |
| FR-201–210 | Image-paint discovery, selection, extraction to an editable PNG, replacement, movement, deletion, resize, rotation, duplication and opacity |
| FR-301–310 | Editable added paths/shapes and replacement properties; arbitrary existing path-stream decomposition remains engine-dependent |
| FR-401–414 | Text/image/rectangle/ellipse/line/arrow/freehand creation, transform, delete, rotate, opacity, z-order, duplicate and properties |
| FR-501–511 | Add/delete/move/rotate/duplicate operations, merge, extract/split and insert; engine models preserve common page sizes |
| FR-601–607 | Highlight, underline, strikeout, comment and freehand creation, editing and deletion (flattened page content) |
| FR-701–705 | AcroForm text, checkbox and select value persistence through pdf-lib; form flattening is supported by the engine architecture |
| FR-801–811 | New, atomic-style save, Save As, Undo/Redo, dirty state, VS Code hot-exit backup, revert, metadata and refreshed post-save rendering |
| FR-901–907 | Custom Editor, commands, Explorer/editor menus, shortcuts, theme variables, settings and independent multi-tab documents |

## Deliberate constraints inherited from PLAN.md

OCR, encrypted-PDF editing, electronic-signature preservation guarantees, secure redaction, paragraph reflow, batch/CLI/MCP operation and complete arbitrary PDF operator rewriting are later-phase items. Existing text/image replacement is flattened by the current pdf-lib adapter. The `PdfEngine` boundary is the integration point for PDFium/WASM.
