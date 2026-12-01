# Editor design

The editor has the five required regions: top toolbar, left thumbnails, center document, right contextual properties and bottom status. VS Code color variables provide light/dark/high-contrast theme behavior.

Selection mode exposes text and detected images. Double-clicking text creates an editable session object. Added or selected objects can be dragged, resized from the lower-right handle, deleted, duplicated, reordered and edited numerically. Text search highlights runs without modifying the document.

Page rendering is observed lazily with a large viewport margin. Thumbnail rendering is asynchronous and initially limited to the first pages to control memory. Render quality and maximum file warning size are settings.
