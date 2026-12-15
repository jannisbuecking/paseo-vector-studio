# PDF Editor for Paseo

Interactive vector PDF & SVG editor right inside [Paseo](https://paseo.sh)—built for tweaking scientific figures, LaTeX/Typst papers, slide decks, HTML/React reports, and standalone PDFs visually, dropping comment pins for your AI agent, and syncing exact changes back to source files or saving directly.

## Features

- **Direct on-canvas text editing:** double-click any label or heading on a PDF to edit it right in place (`Shift+Enter` for multi-line text), adjust alignment (`Left` / `Center` / `Right` / `Center on Page`), font size (type exact `pt` or `−`/`+`), bold/italic, and color while preserving the PDF's **embedded TrueType fonts**. Double-click empty space to add new text anywhere.
- **Visual Agent Comment Pins (`C`):** drop numbered instruction pins anywhere on a PDF (or anchored to a selected element) to tell your agent what to change (e.g. *"remove bar outlines"* or *"make this section 2 columns"*). Pins are never printed into saved PDFs, and appear as numbered amber markers on the preview PNG sent to your agent.
- **Select & edit non-text vector elements:** click legends, colored bars, schematic boxes, error bars, significance brackets, axis lines, embedded images, and plotted curves to move, scale, recolor (using the figure's own extracted palette + 12 standard colors + custom `#hex`), or delete them losslessly.
- **Multi-select, group move & align:** draw a selection rectangle on empty space or `Shift+Click` / `Cmd+Click` to select multiple items, drag or arrow-key nudge them together (`← ↑ ↓ →` = 2 pt, `Shift+Arrow` = 10 pt), align (`Left` / `Center H` / `Right` / `Top` / `Middle V` / `Bottom`), or distribute evenly.
- **Instant live dragging, print-quality zoom & mobile touch support:** actual text & graphic cutouts glide at 60 FPS while dragging (with zero-lag optimistic updates), two-finger pinch-to-zoom works on macOS/Windows/Linux touchpads and mobile touchscreens (dynamically re-rendering vector pages up to **600 DPI**), and a compact mobile quick-action bar keeps the canvas spacious on narrow screens.
- **Two sync modes:**
  1. **Save PDF / Save As (instant):** writes a patched vector PDF immediately across all edited pages (automatically keeping a `<name>.orig.pdf` backup on overwrite so you can always revert) plus a `.figedit.json` sidecar.
  2. **Sync to Agent (1-click multi-page sync):** auto-detects matching source files (`.py`, `.R`, `.ipynb`, `.tex`, `.typ`, `.qmd`, `.rmd`, `.md`, `.html`, `.css`, `.tsx`/`.ts`/`.js`, `.svg`) or works cleanly for standalone PDFs, bundles edits and comment pins across all edited pages + a target preview PNG, and lets you **Attach to Message** (without sending), **Insert in Draft**, or **Send Now**.

## Install

Requires Paseo `>=0.18.0` with plugins enabled, Node.js (`npm`), and either [`uv`](https://docs.astral.sh/uv/) (recommended, auto-bootstraps `pymupdf` & `pymupdf-fonts`) or Python 3 with `pymupdf` installed on the daemon host (macOS, Linux, or Windows).

```sh
paseo plugin add https://github.com/jannisbuecking/paseo-pdf-editor.git
```

## Opening a PDF

- Click **`PDF Editor`** in the top-right workspace header.
- Open any `.pdf` or `.svg` from the Files tree via **Open with → PDF Editor**.
- Run `/pdfedit [path]` in chat or **Open PDF Editor** from the Command Center.

## Development

```sh
npm install
npm run typecheck
```

## License

MIT — see [LICENSE](LICENSE).
