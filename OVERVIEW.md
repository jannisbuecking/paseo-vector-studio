# Vector Studio for Paseo

Visual PDF & SVG editor right inside Paseo—built for scientific figures, LaTeX/Typst papers, slide decks, HTML/React reports, diagrams, and standalone PDFs, with instant vector saving and 1-click **Sync to Agent**.

## What you can do

- **Open any `.pdf` or `.svg`** from the **Vector Studio** workspace header button, the Files tree (**Open with → Vector Studio**), Command Center, or `/vector [path]`.
- **Edit text inline on the canvas:** double-click any label or heading to type right in place (`Shift+Enter` for multi-line text), align (`Left` / `Center` / `Right` / `Center on Page`), resize by typing exact `pt`, or recolor while reusing the document's own embedded fonts (with full Latin, Greek/Math, and CJK fallback).
- **Edit, snap & insert vector elements:** move legends, bars, diagram boxes, error bars, brackets, axes, images, and curves at 60 FPS with **Smart Snap Guides** (`Alt`/`Option` to bypass), multi-select & align, recolor boxes in place, or draw new vector arrows, boxes, and lines and insert workspace `.png`/`.jpg`/`.svg` images.
- **Visual Agent Comment Pins & Area Boxes (`C`):** click to drop a numbered instruction pin or drag a box over any section/table/subplot to guide your agent without altering the saved PDF.
- **Page Management & Before/After Compare:** open the collapsible **Pages** thumbnail strip to jump, reorder, duplicate, rotate 90°, insert blank pages, or delete pages (preserving bookmarks/metadata), and toggle the **Original ⇄ Edited** split slider anytime.
- **Instant Save or Multi-Page Sync to Agent:** save a patched vector PDF immediately (with automatic `.orig.pdf` backup), or attach edits, comment pins, and per-page preview PNGs directly to your current chat message without sending.

## Requirements

Runs a local Python worker via `uv` (`pymupdf` and `pymupdf-fonts`, or system Python 3 with `pymupdf`) on the Paseo daemon host (macOS, Linux, or Windows). All rendering and edits stay strictly local inside your workspace.
