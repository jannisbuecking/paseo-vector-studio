# Vector Studio for Paseo

Interactive visual editor for **PDF, SVG, HTML, Markdown, and LaTeX** files right inside [Paseo](https://paseo.sh) — built for tweaking scientific figures, interactive HTML apps, papers, slide decks, reports, and notes visually, dropping comment pins for your AI agent, and syncing exact changes back to source files or saving directly as vector PDF.

![Vector Studio overview showing direct PDF editing, live interactive HTML mode, and rich Markdown reflow](assets/listing/01-hero.png)

## Showcase

### Direct vector editing with embedded fonts and split compare

Click, drag, resize, align, or edit text inline (`B`, `I`, `U`, `x²`, `x₂`) while preserving embedded TrueType fonts, mixed bold/italic/monospace runs, and multi-line paragraph reflow. Magnetic Smart Snap Guides keep labels and bars aligned at 60 FPS, and Before/After Split Compare previews every change before saving.

![Direct vector editing with Smart Snap Guides, Inspector controls, and Before/After Split Compare](assets/listing/02-vector-editing.png)

### Live interactive HTML browsing, DOM editing, and Sync to Agent

Open `.html` files directly in a live browser view with local CSS, JS, and images bundled automatically. Switch smoothly between **Browse**, **Edit**, and **Comment** without reloading, then attach exact CSS selectors and numbered comment pins straight to your Paseo chat draft or send directly to an agent.

![Live HTML Studio with DOM inspection, numbered comment pin, and Sync to Agent dialog](assets/listing/03-live-html-agent-sync.png)

### Five workspace document formats in one studio

Work seamlessly across multi-page **PDF** slide decks and papers, recolorable **SVG** diagrams, **HTML** web apps, **Markdown** notes, and **LaTeX** manuscripts.

![Multi-format studio showcasing PDF slide decks, SVG diagrams, Markdown notes, and LaTeX manuscripts](assets/listing/04-multi-format-studio.png)

## Features

- **Direct on-canvas text editing:** double-click any label or heading to edit it right in place (`Shift+Enter` for multi-line text), adjust alignment (`Left` / `Center` / `Right`), font size (type exact `pt` or `−`/`+`), bold/italic, and color while preserving the PDF's **embedded TrueType fonts** (with full Latin, Greek/Math, and CJK fallback). Double-click empty space to add new text anywhere.
- **Visual Agent Comment Pins & Area Boxes (`C`):** click to drop a numbered instruction pin or drag to highlight an entire paragraph, table, or subplot with an amber area box. Comments are never printed into saved PDFs and appear as numbered amber markers on the preview PNG(s) sent to your agent.
- **Insert Vector Shapes & Workspace Images (`+`):** draw crisp vector arrows, boxes, and lines directly on the PDF or embed workspace `.png`, `.jpg`, and vector `.svg` images with full stroke/fill/resize controls.
- **Select, edit, snap & align vector elements:** click legends, colored bars, schematic boxes, error bars, significance brackets, axis lines, embedded images, and plotted curves to move (with live **magnetic Smart Snap Guides** — hold `Alt`/`Option` to bypass), scale, recolor, or delete them losslessly. Draw a rectangle or `Shift+Click` to multi-select, align, or distribute evenly.
- **Page Management Strip & Before/After Compare:** open the collapsible **Pages** thumbnail strip to jump, reorder, duplicate, rotate 90°, insert blank pages, or delete pages (preserving bookmarks/metadata and remapping saved edits automatically); toggle **Before / After Compare** for a split-view slider against the original PDF.
- **Instant live dragging, print-quality zoom & mobile touch support:** actual text & graphic cutouts glide at 60 FPS while dragging, two-finger pinch-to-zoom works on macOS/Windows/Linux touchpads and mobile touchscreens (dynamically re-rendering vector pages up to **600 DPI**), and a compact mobile quick-action bar keeps the canvas spacious on narrow screens.
- **Two sync modes:**
  1. **Save PDF / Save As (instant):** writes a patched vector PDF immediately across all edited pages (automatically keeping a `<name>.orig.pdf` backup on overwrite so you can always revert, preserving TOC bookmarks & metadata) plus a `.figedit.json` sidecar.
  2. **Sync to Agent (1-click multi-page sync):** auto-detects matching source files (`.py`, `.R`, `.ipynb`, `.tex`, `.typ`, `.qmd`, `.rmd`, `.md`, `.html`, `.css`, `.tsx`/`.ts`/`.js`, `.svg`) or works cleanly for standalone PDFs, bundles edits, comment pins, and **per-page target preview PNGs** across all edited pages, and lets you **Attach to Message** (without sending), **Insert in Draft**, or **Send Now**.

## Install

Requires Paseo `>=0.18.0` with plugins enabled, Node.js (`npm`), and either [`uv`](https://docs.astral.sh/uv/) (recommended, auto-bootstraps `pymupdf` & `pymupdf-fonts`) or Python 3 with `pymupdf` installed on the daemon host (macOS, Linux, or Windows).

```sh
paseo plugin add https://github.com/jannisbuecking/paseo-vector-studio.git
```

## Opening a file

- Click **`Vector Studio`** in the top-right workspace header.
- Open any `.pdf`, `.svg`, `.html`/`.htm`, `.md`, or `.tex` file from the Files tree via **Open with → Vector Studio**.
- Run `/vector [path]` in chat or **Open Vector Studio** from the Command Center.

## Development

```sh
npm install
npm run typecheck
```

## License

MIT — see [LICENSE](LICENSE).
