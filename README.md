# PDF Editor for Paseo

Interactive vector PDF & SVG editor right inside [Paseo](https://paseo.sh)—built for tweaking scientific figures and PDFs visually and syncing exact changes back to your plotting scripts.

## Features

- **Direct on-canvas text editing:** double-click any label or heading on a PDF to edit it right in place, adjust alignment (`Left` / `Center` / `Right` / `Center on Page`), font size (type exact `pt` or `−`/`+`), bold/italic, and color while preserving the PDF's **embedded TrueType fonts**.
- **Select & edit non-text vector elements:** click legends, colored bars, schematic boxes, error bars, significance brackets, axis lines, embedded images, and plotted curves to move, scale, recolor (using the figure's own extracted palette + custom `#hex`), or delete them losslessly.
- **Multi-select, group move & align:** draw a selection rectangle on empty space or `Shift+Click` / `Cmd+Click` to select multiple items, drag or arrow-key nudge them together (`← ↑ ↓ →` = 2 pt, `Shift+Arrow` = 10 pt), align (`Left` / `Center H` / `Right` / `Top` / `Middle V` / `Bottom`), or distribute evenly.
- **Instant live dragging, print-quality zoom & mobile touch support:** actual text & graphic cutouts glide at 60 FPS while dragging (with zero-lag optimistic updates), two-finger pinch-to-zoom works on macOS/Windows/Linux touchpads and mobile touchscreens (dynamically re-rendering vector pages up to **600 DPI**), and a compact mobile quick-action bar keeps the canvas spacious on narrow screens.
- **Two sync modes:**
  1. **Save PDF / Save As (instant):** writes a patched vector PDF immediately (automatically keeping a `<name>.orig.pdf` backup on overwrite so you can always revert, preserving edits across multi-page PDFs) plus a `.figedit.json` sidecar.
  2. **Sync to Code (1-click agent sync):** auto-detects the source Python/R/TeX plotting script and line numbers, compiles your exact edits + target preview PNG, and lets you **Attach to Message** (adds a chip to your current draft without sending), **Insert in Draft**, or **Send Now**.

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
