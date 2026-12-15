# Vector Studio

Visual editor for PDF, SVG, HTML, Markdown, and LaTeX files inside Paseo. Edit text, vector elements, and live HTML pages directly on the canvas, drop numbered comment pins for your agent, and either save a patched vector PDF immediately or sync structured edits back to your source files.

## How it works

PDF, SVG, Markdown, and LaTeX files are inspected and patched locally through a persistent Python worker using PyMuPDF, preserving embedded fonts, page bookmarks, metadata, and underlying graphics. HTML files open directly in a live interactive browser view (with local CSS, JS, and images bundled automatically) so you can browse tabs and widgets normally, then switch to Edit or Comment mode on the exact view you navigated to.

## Setup

PDF, SVG, Markdown, and LaTeX editing requires `uv` (which fetches `pymupdf` and `pymupdf-fonts` automatically) or Python 3 with `pymupdf` installed on the Paseo daemon host. Optional LaTeX compilers (`tectonic`, `xelatex`, `pdflatex`, or `lualatex`) are used automatically for `.tex` files when available, with a built-in preview fallback when none is installed. Live HTML mode runs directly in the browser with no extra setup.

## Capabilities

- **Open workspace files:** access `.pdf`, `.svg`, `.html`/`.htm`, `.md`, and `.tex` files from the Vector Studio header button, the Files panel (**Open with -> Vector Studio**), Command Center, or `/vector [path]`.
- **Direct text editing:** double-click text to edit inline (`Shift+Enter` for new lines), preserve mixed inline styles (bold, italic, monospace) and multi-line paragraph reflow, toggle bold, italic, underline, superscript, and subscript, adjust alignment, type exact font sizes, and pick from document colors, standard colors, custom swatches, or hex codes.
- **Vector elements and smart snap guides:** drag legends, bars, shapes, brackets, error bars, curves, axes, and images with magnetic snap guides (hold `Alt`/`Option` to bypass), multi-select by marquee or `Shift+Click` to move or align groups, recolor bars and shapes in place, and insert vector arrows, boxes, lines, or workspace images.
- **Live HTML mode:** switch between Browse, Edit, and Comment without reloading the page; edit leaf text inline, drag elements, restyle colors or sizes, and sync exact CSS selectors back to the source HTML/CSS/JS.
- **Agent comment pins and area boxes:** drop numbered amber pins or drag area boxes to give spatial instructions to your agent; pins appear on preview images sent to the agent and are never written into saved PDFs.
- **Page management and compare view:** jump, reorder, rotate, duplicate, insert blank pages, or delete pages in multi-page PDFs, and compare original vs. edited pages with a split-view slider.
- **Local saving and Sync to Agent:** save patched PDFs locally (creating an `.orig.pdf` backup on first overwrite, or exporting `_edited.pdf` for non-PDF sources) or attach structured edits, comments, and preview PNGs directly to your current chat draft without sending. All processing runs locally within the active workspace.
