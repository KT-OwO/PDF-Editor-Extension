# Editor design

The editor has the five required regions: top toolbar, left thumbnails, center document, right contextual properties and bottom status. VS Code color variables provide light/dark/high-contrast theme behavior.

Selection modes expose text and supported paths. Double-clicking text opens inline editing. Rectangles and ellipses resize from any corner. Lines and arrows move by their centers and resize or rotate by their endpoints. Text search highlights runs without modifying the document.

Page rendering is observed lazily with a large viewport margin. Thumbnail rendering is asynchronous and initially limited to the first pages to control memory. Render quality and maximum file warning size are settings.
