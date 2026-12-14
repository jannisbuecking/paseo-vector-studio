# PDF Editor for Paseo

Click-and-edit vector PDF and SVG figures directly inside Paseo, with instant vector saving and 1-click **Sync to Code** back to your coding agent.

## What you can do

- **Open any `.pdf` or `.svg`** from the **PDF Editor** workspace header button, the Files tree (**Open with → PDF Editor**), Command Center, or `/pdfedit [path]`.
- **Edit text directly on the canvas:** double-click any label or heading to type right in place, align (`Left` / `Center` / `Right` / `Center on Page`), resize by typing exact `pt`, or recolor while reusing the PDF's own embedded fonts.
- **Edit non-text figure elements:** select legends, colored bars, schematic boxes, error bars, brackets, axis lines, embedded images, and plotted curves to move, scale, recolor (auto-suggested from the figure's own colors + custom `#hex`), or delete.
- **Multi-select & align:** draw a selection rectangle or `Shift+Click` to move a group together, align edges/centers, or distribute evenly.
- **Trackpad & keyboard native:** pinch-to-zoom with dynamic high-DPI vector re-rendering (up to 600 DPI), smooth two-finger horizontal & vertical scrolling, arrow-key nudging (`← ↑ ↓ →`, `Shift+Arrow` = 10 pt), `Delete`, and a resizable, collapsible Inspector sidebar.
- **Instant Save PDF or Sync to Code:** save a patched vector PDF immediately (with automatic `.orig.pdf` backup and multi-page support), or attach your recorded edits + target preview PNG directly to your current chat message without sending.

## Requirements

Runs a local Python worker via `uv` (`pymupdf` and `pymupdf-fonts`) on the Paseo daemon host. All rendering and file edits stay strictly local inside your workspace.
