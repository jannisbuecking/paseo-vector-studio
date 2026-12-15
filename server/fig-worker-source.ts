// Auto-generated from server/fig_worker.py — do not edit manually.
export const FIG_WORKER_PY = `#!/usr/bin/env python3
"""Persistent JSON-lines vector inspection and lossless patching worker for Paseo Vector Studio."""

from __future__ import annotations

import base64
from collections import OrderedDict
import difflib
from functools import lru_cache
import html as html_lib
import io
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Any

import pymupdf

_MAX_CACHED_DOCS = 4
_MAX_CACHED_FONT_PAGES = 12
_DOC_CACHE: OrderedDict[tuple[str, int, int], pymupdf.Document] = OrderedDict()
_FONT_CACHE: OrderedDict[tuple[str, int, int, int], list[tuple[str, pymupdf.Font]]] = OrderedDict()
_TEXT_CACHE: OrderedDict[tuple[str, int, int, int], list[dict[str, Any]]] = OrderedDict()
_CHROMIUM_BIN_CHECKED = False
_CHROMIUM_BIN_PATH: str | None = None


def _file_cache_key(file_path: str) -> tuple[str, int, int]:
    abs_path = os.path.abspath(file_path)
    st = os.stat(abs_path)
    return (abs_path, st.st_mtime_ns, st.st_size)


def _invalidate_cache_for(file_path: str) -> None:
    abs_path = os.path.abspath(file_path)
    for k in [key for key in _DOC_CACHE if key[0] == abs_path]:
        doc = _DOC_CACHE.pop(k, None)
        if doc is not None:
            try:
                doc.close()
            except Exception:
                pass
    for k in [key for key in _FONT_CACHE if key[0] == abs_path]:
        _FONT_CACHE.pop(k, None)
    for k in [key for key in _TEXT_CACHE if key[0] == abs_path]:
        _TEXT_CACHE.pop(k, None)


def get_cached_pdf(file_path: str) -> tuple[pymupdf.Document, tuple[str, int, int]]:
    key = _file_cache_key(file_path)
    cached = _DOC_CACHE.get(key)
    if cached is not None and not cached.is_closed:
        _DOC_CACHE.move_to_end(key)
        return cached, key

    # Evict stale versions of the same file path before opening the updated file
    _invalidate_cache_for(file_path)
    doc = open_as_pdf(file_path)
    if getattr(doc, "needs_pass", False):
        doc.close()
        raise ValueError("This PDF is password-protected and cannot be edited.")
    if len(doc) == 0:
        doc.close()
        raise ValueError("Document has no pages")

    _DOC_CACHE[key] = doc
    while len(_DOC_CACHE) > _MAX_CACHED_DOCS:
        _, evicted = _DOC_CACHE.popitem(last=False)
        try:
            evicted.close()
        except Exception:
            pass
    return doc, key


def get_cached_embedded_fonts(
    src_doc: pymupdf.Document,
    doc_key: tuple[str, int, int],
    page_index: int,
) -> list[tuple[str, pymupdf.Font]]:
    fkey = (doc_key[0], doc_key[1], doc_key[2], page_index)
    cached = _FONT_CACHE.get(fkey)
    if cached is not None:
        _FONT_CACHE.move_to_end(fkey)
        return cached
    fonts = extract_page_embedded_fonts(src_doc, page_index)
    _FONT_CACHE[fkey] = fonts
    while len(_FONT_CACHE) > _MAX_CACHED_FONT_PAGES:
        _FONT_CACHE.popitem(last=False)
    return fonts


def get_cached_text_elements(
    src_doc: pymupdf.Document,
    doc_key: tuple[str, int, int],
    page_index: int,
    pix: pymupdf.Pixmap | None = None,
    scale: float = 1.0,
) -> list[dict[str, Any]]:
    tkey = (doc_key[0], doc_key[1], doc_key[2], page_index)
    cached = _TEXT_CACHE.get(tkey)
    if cached is not None:
        _TEXT_CACHE.move_to_end(tkey)
        return cached
    texts = extract_text_elements(src_doc[page_index], pix, scale)
    _TEXT_CACHE[tkey] = texts
    while len(_TEXT_CACHE) > _MAX_CACHED_FONT_PAGES:
        _TEXT_CACHE.popitem(last=False)
    return texts


def _public_text_elements(texts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{k: v for k, v in it.items() if not k.startswith("_")} for it in texts]


def rgb_int_to_hex(color_int: int) -> str:
    r = (color_int >> 16) & 0xFF
    g = (color_int >> 8) & 0xFF
    b = color_int & 0xFF
    return f"#{r:02x}{g:02x}{b:02x}"


def rgb_tuple_to_hex(rgb: tuple[float, ...] | list[float] | None) -> str | None:
    if not rgb or len(rgb) < 3:
        return None
    r = max(0, min(255, int(round(rgb[0] * 255))))
    g = max(0, min(255, int(round(rgb[1] * 255))))
    b = max(0, min(255, int(round(rgb[2] * 255))))
    return f"#{r:02x}{g:02x}{b:02x}"


def hex_to_rgb_tuple(hex_color: str | None) -> tuple[float, float, float]:
    if not hex_color or not isinstance(hex_color, str):
        return (0.07, 0.07, 0.07)
    s = hex_color.strip().lstrip("#")
    if len(s) == 3:
        s = "".join(ch * 2 for ch in s)
    if len(s) != 6:
        return (0.07, 0.07, 0.07)
    try:
        return (int(s[0:2], 16) / 255.0, int(s[2:4], 16) / 255.0, int(s[4:6], 16) / 255.0)
    except ValueError:
        return (0.07, 0.07, 0.07)


_DOC_BASE_CSS = """
body {
  font-family: sans-serif;
  font-size: 10.5pt;
  line-height: 1.5;
  color: #1f2937;
  margin: 0;
}
h1 { font-size: 20pt; font-weight: bold; color: #111827; margin: 0 0 8pt 0; line-height: 1.2; }
h2 { font-size: 14pt; font-weight: bold; color: #111827; margin: 16pt 0 6pt 0; border-bottom: 0.75pt solid #e5e7eb; padding-bottom: 3pt; }
h3 { font-size: 11.5pt; font-weight: bold; color: #1f2937; margin: 12pt 0 4pt 0; }
h4 { font-size: 10.5pt; font-weight: bold; color: #374151; margin: 10pt 0 3pt 0; }
p { margin: 0 0 8pt 0; }
ul, ol { margin: 4pt 0 8pt 0; padding-left: 18pt; }
li { margin: 2pt 0; }
blockquote {
  margin: 8pt 0;
  padding: 6pt 10pt;
  border-left: 3pt solid #2563eb;
  background-color: #f8fafc;
  color: #334155;
}
code {
  font-family: monospace;
  font-size: 9pt;
  background-color: #f1f5f9;
  padding: 1pt 3pt;
  color: #0f172a;
}
pre {
  font-family: monospace;
  font-size: 8.5pt;
  background-color: #f8fafc;
  border: 0.75pt solid #e2e8f0;
  padding: 8pt 10pt;
  margin: 8pt 0;
  white-space: pre-wrap;
  color: #0f172a;
}
table {
  width: 100%;
  border-collapse: collapse;
  margin: 10pt 0;
  font-size: 9.5pt;
}
th {
  background-color: #f1f5f9;
  color: #0f172a;
  font-weight: bold;
  text-align: left;
  padding: 5pt 7pt;
  border: 0.75pt solid #cbd5e1;
}
td {
  padding: 5pt 7pt;
  border: 0.75pt solid #e2e8f0;
  vertical-align: top;
}
hr {
  border: none;
  border-top: 0.75pt solid #cbd5e1;
  margin: 12pt 0;
}
a { color: #2563eb; text-decoration: none; }
.meta-line { color: #64748b; font-size: 9.5pt; margin: 0 0 10pt 0; }
.abstract-box {
  background-color: #f8fafc;
  border: 0.75pt solid #e2e8f0;
  padding: 8pt 12pt;
  margin: 10pt 0 14pt 0;
  font-size: 9.8pt;
}
.math-block {
  font-family: serif;
  font-style: italic;
  text-align: center;
  margin: 10pt 0;
  padding: 6pt 10pt;
  background-color: #f8fafc;
  font-size: 10.5pt;
}
"""


def _render_html_to_pdf_bytes(
    html_text: str,
    base_dir: Path | None = None,
    user_css: str | None = None,
    page_w: float = 595.0,
    page_h: float = 842.0,
    margin: float = 42.0,
) -> bytes:
    """Render HTML + CSS into a crisp multi-page vector PDF using PyMuPDF Story."""
    archive = None
    if base_dir is not None and base_dir.exists():
        try:
            archive = pymupdf.Archive(str(base_dir))
        except Exception:
            archive = None

    kwargs: dict[str, Any] = {"html": html_text}
    if user_css:
        kwargs["user_css"] = user_css
    if archive is not None:
        kwargs["archive"] = archive

    story = pymupdf.Story(**kwargs)
    buf = io.BytesIO()
    writer = pymupdf.DocumentWriter(buf)
    mediabox = pymupdf.Rect(0, 0, page_w, page_h)
    where = pymupdf.Rect(margin, margin, page_w - margin, page_h - margin)

    more = 1
    pages = 0
    while more and pages < 60:
        dev = writer.begin_page(mediabox)
        more, _ = story.place(where)
        story.draw(dev)
        writer.end_page()
        pages += 1
    writer.close()
    return buf.getvalue()


def _md_inline(text: str) -> str:
    """Format inline Markdown syntax (code, bold, italic, links, images) safely."""
    code_spans: list[str] = []

    def _stash_code(m: re.Match[str]) -> str:
        code_spans.append(f"<code>{html_lib.escape(m.group(1))}</code>")
        return f"\\x00CODE{len(code_spans) - 1}\\x00"

    s = re.sub(r"\`([^\`]+)\`", _stash_code, text)
    s = html_lib.escape(s)
    # Images ![alt](src)
    s = re.sub(r"!\\[([^\\]]*)\\]\\(([^)]+)\\)", r'<img src="\\2" alt="\\1" style="max-width:100%;" />', s)
    # Links [text](url)
    s = re.sub(r"\\[([^\\]]+)\\]\\(([^)]+)\\)", r'<a href="\\2">\\1</a>', s)
    # Bold + italic
    s = re.sub(r"\\*\\*\\*([^*]+)\\*\\*\\*", r"<strong><em>\\1</em></strong>", s)
    # Bold
    s = re.sub(r"\\*\\*([^*]+)\\*\\*", r"<strong>\\1</strong>", s)
    s = re.sub(r"__([^_]+)__", r"<strong>\\1</strong>", s)
    # Italic
    s = re.sub(r"(?<!\\*)\\*([^*]+)\\*(?!\\*)", r"<em>\\1</em>", s)
    s = re.sub(r"(?<!\\w)_([^_]+)_(?!\\w)", r"<em>\\1</em>", s)
    # Strikethrough
    s = re.sub(r"~~([^~]+)~~", r"<s>\\1</s>", s)
    for idx, snippet in enumerate(code_spans):
        s = s.replace(f"\\x00CODE{idx}\\x00", snippet)
    return s


def _markdown_to_html(md_text: str) -> str:
    """Pure-Python Markdown -> clean HTML document converter (zero external deps)."""
    lines = md_text.replace("\\r\\n", "\\n").replace("\\r", "\\n").split("\\n")
    out: list[str] = []
    i = 0

    # Optional YAML frontmatter
    if len(lines) >= 3 and lines[0].strip() == "---":
        fm_end = -1
        for k in range(1, min(len(lines), 40)):
            if lines[k].strip() in ("---", "..."):
                fm_end = k
                break
        if fm_end > 0:
            meta: dict[str, str] = {}
            for line in lines[1:fm_end]:
                if ":" in line:
                    mk, mv = line.split(":", 1)
                    meta[mk.strip().lower()] = mv.strip().strip('"').strip("'")
            if meta.get("title"):
                out.append(f"<h1>{html_lib.escape(meta['title'])}</h1>")
            meta_bits = [meta[k] for k in ("author", "date", "subtitle") if meta.get(k)]
            if meta_bits:
                out.append(f'<p class="meta-line">{html_lib.escape(" · ".join(meta_bits))}</p>')
            i = fm_end + 1

    n = len(lines)
    while i < n:
        line = lines[i]
        stripped = line.strip()

        if not stripped:
            i += 1
            continue

        # Fenced code block
        if stripped.startswith("\`\`\`") or stripped.startswith("~~~"):
            fence = stripped[:3]
            code_lines: list[str] = []
            i += 1
            while i < n and not lines[i].strip().startswith(fence):
                code_lines.append(lines[i])
                i += 1
            if i < n:
                i += 1
            out.append(f"<pre>{html_lib.escape(chr(10).join(code_lines))}</pre>")
            continue

        # Horizontal rule
        if re.match(r"^(\\*\\s*\\*\\s*\\*|-\\s*-\\s*-|_\\s*_\\s*_)\\s*$", stripped):
            out.append("<hr />")
            i += 1
            continue

        # ATX Heading
        hm = re.match(r"^(#{1,6})\\s+(.+?)\\s*#*$", stripped)
        if hm:
            lvl = min(6, len(hm.group(1)))
            out.append(f"<h{lvl}>{_md_inline(hm.group(2))}</h{lvl}>")
            i += 1
            continue

        # Pipe table (header row + separator row)
        if "|" in stripped and i + 1 < n and re.match(r"^\\s*\\|?[\\s:\\-|]+\\|[\\s:\\-|]*$", lines[i + 1]):
            def _split_row(row_str: str) -> list[str]:
                r = row_str.strip()
                if r.startswith("|"):
                    r = r[1:]
                if r.endswith("|"):
                    r = r[:-1]
                return [c.strip() for c in r.split("|")]

            headers = _split_row(stripped)
            i += 2
            body_rows: list[list[str]] = []
            while i < n and "|" in lines[i] and lines[i].strip():
                body_rows.append(_split_row(lines[i]))
                i += 1
            tbl = ["<table><thead><tr>"]
            for h in headers:
                tbl.append(f"<th>{_md_inline(h)}</th>")
            tbl.append("</tr></thead><tbody>")
            for r in body_rows:
                tbl.append("<tr>")
                for cell in r:
                    tbl.append(f"<td>{_md_inline(cell)}</td>")
                tbl.append("</tr>")
            tbl.append("</tbody></table>")
            out.append("".join(tbl))
            continue

        # Blockquote
        if stripped.startswith(">"):
            q_lines: list[str] = []
            while i < n and lines[i].strip().startswith(">"):
                q_lines.append(re.sub(r"^\\s*>\\s?", "", lines[i]))
                i += 1
            out.append(f"<blockquote><p>{_md_inline(' '.join(q_lines))}</p></blockquote>")
            continue

        # Unordered list
        if re.match(r"^[-*+]\\s+", stripped):
            items: list[str] = []
            while i < n and re.match(r"^\\s*[-*+]\\s+", lines[i]):
                item_txt = re.sub(r"^\\s*[-*+]\\s+", "", lines[i])
                items.append(f"<li>{_md_inline(item_txt)}</li>")
                i += 1
            out.append(f"<ul>{''.join(items)}</ul>")
            continue

        # Ordered list
        if re.match(r"^\\d+\\.\\s+", stripped):
            items = []
            while i < n and re.match(r"^\\s*\\d+\\.\\s+", lines[i]):
                item_txt = re.sub(r"^\\s*\\d+\\.\\s+", "", lines[i])
                items.append(f"<li>{_md_inline(item_txt)}</li>")
                i += 1
            out.append(f"<ol>{''.join(items)}</ol>")
            continue

        # Paragraph
        p_lines: list[str] = [stripped]
        i += 1
        while i < n:
            nxt = lines[i].strip()
            if (
                not nxt
                or nxt.startswith("#")
                or nxt.startswith("\`\`\`")
                or nxt.startswith("~~~")
                or nxt.startswith(">")
                or re.match(r"^[-*+]\\s+", nxt)
                or re.match(r"^\\d+\\.\\s+", nxt)
                or re.match(r"^(\\*\\s*\\*\\s*\\*|-\\s*-\\s*-|_\\s*_\\s*_)\\s*$", nxt)
            ):
                break
            p_lines.append(nxt)
            i += 1
        out.append(f"<p>{_md_inline(' '.join(p_lines))}</p>")

    return f"<!DOCTYPE html><html><head><meta charset='utf-8'></head><body>{''.join(out)}</body></html>"


_TEX_SYMBOLS = {
    r"\\alpha": "α", r"\\beta": "β", r"\\gamma": "γ", r"\\delta": "δ", r"\\epsilon": "ε",
    r"\\varepsilon": "ε", r"\\zeta": "ζ", r"\\eta": "η", r"\\theta": "θ", r"\\lambda": "λ",
    r"\\mu": "μ", r"\\nu": "ν", r"\\pi": "π", r"\\rho": "ρ", r"\\sigma": "σ", r"\\tau": "τ",
    r"\\phi": "φ", r"\\varphi": "φ", r"\\chi": "χ", r"\\psi": "ψ", r"\\omega": "ω",
    r"\\Gamma": "Γ", r"\\Delta": "Δ", r"\\Theta": "Θ", r"\\Lambda": "Λ", r"\\Sigma": "Σ",
    r"\\Phi": "Φ", r"\\Psi": "Ψ", r"\\Omega": "Ω",
    r"\\times": "×", r"\\cdot": "·", r"\\pm": "±", r"\\mp": "∓", r"\\leq": "≤", r"\\le": "≤",
    r"\\geq": "≥", r"\\ge": "≥", r"\\neq": "≠", r"\\approx": "≈", r"\\sim": "∼", r"\\equiv": "≡",
    r"\\infty": "∞", r"\\partial": "∂", r"\\nabla": "∇", r"\\sum": "∑", r"\\prod": "∏",
    r"\\int": "∫", r"\\rightarrow": "→", r"\\to": "→", r"\\leftarrow": "←", r"\\Rightarrow": "⇒",
    r"\\leftrightarrow": "↔", r"\\in": "∈", r"\\notin": "∉", r"\\subset": "⊂", r"\\subseteq": "⊆",
    r"\\forall": "∀", r"\\exists": "∃", r"\\ldots": "…", r"\\dots": "…", r"\\cdots": "⋯",
    r"\\deg": "°", r"\\prime": "′", r"\\textdegree": "°", r"\\%": "%", r"\\_": "_", r"\\&": "&",
    r"\\$": "$", r"\\#": "#", r"---": "—", r"--": "–",
    r"\\LaTeX": "LaTeX", r"\\TeX": "TeX",
}


def _tex_clean_inline(text: str) -> str:
    """Convert common inline LaTeX commands and math notation into readable HTML."""
    s = text.replace("~", " ")
    # Replace \\text{...} / \\mathrm{...} inside math
    s = re.sub(r"\\\\(?:text|mathrm|operatorname)\\{([^{}]+)\\}", lambda m: m.group(1), s)
    # Replace \\frac{a}{b} (allowing nested braces like W_{page}) -> (a / b)
    _brace_arg = r"\\{((?:[^{}]|\\{[^{}]*\\})+)\\}"
    for _ in range(3):
        nxt = re.sub(r"\\\\frac" + _brace_arg + _brace_arg, lambda m: f"({m.group(1)} / {m.group(2)})", s)
        if nxt == s:
            break
        s = nxt
    # Replace \\sqrt{x} -> √(x)
    s = re.sub(r"\\\\sqrt" + _brace_arg, lambda m: f"√({m.group(1)})", s)
    # Replace \\cite{...} / \\ref{...}
    s = re.sub(r"\\\\cite[a-zA-Z]*\\{([^{}]+)\\}", lambda m: f"[{m.group(1)}]", s)
    s = re.sub(r"\\\\ref\\{([^{}]+)\\}", lambda m: f"[{m.group(1)}]", s)
    s = re.sub(r"\\\\label\\{[^{}]+\\}", "", s)
    s = re.sub(r"\\\\footnote\\{([^{}]+)\\}", lambda m: f" ({m.group(1)})", s)
    # Replace symbols before escaping
    for cmd, sym in _TEX_SYMBOLS.items():
        if cmd.startswith("\\\\") and cmd[1:].isalpha():
            s = re.sub(re.escape(cmd) + r"(?![a-zA-Z])", lambda _m, rep=sym: rep, s)
        else:
            s = s.replace(cmd, sym)

    # Stash formatting commands before HTML escaping
    s = re.sub(r"\\\\textbf\\{([^{}]+)\\}", lambda m: f"\\x01B\\x02{m.group(1)}\\x01/B\\x02", s)
    s = re.sub(r"\\\\(?:textit|emph)\\{([^{}]+)\\}", lambda m: f"\\x01I\\x02{m.group(1)}\\x01/I\\x02", s)
    s = re.sub(r"\\\\texttt\\{([^{}]+)\\}", lambda m: f"\\x01C\\x02{m.group(1)}\\x01/C\\x02", s)
    s = re.sub(r"\\\\underline\\{([^{}]+)\\}", lambda m: f"\\x01U\\x02{m.group(1)}\\x01/U\\x02", s)
    s = re.sub(r"\\\\href\\{([^{}]+)\\}\\{([^{}]+)\\}", lambda m: m.group(2), s)
    s = re.sub(r"\\\\url\\{([^{}]+)\\}", lambda m: f"\\x01C\\x02{m.group(1)}\\x01/C\\x02", s)
    # Inline math $...$ -> italic
    s = re.sub(r"\\$([^$]+)\\$", lambda m: f"\\x01I\\x02{m.group(1)}\\x01/I\\x02", s)
    # Superscripts / subscripts (braced and single-character in math)
    s = re.sub(r"\\^\\{([^{}]+)\\}", lambda m: f"\\x01SUP\\x02{m.group(1)}\\x01/SUP\\x02", s)
    s = re.sub(r"_\\{([^{}]+)\\}", lambda m: f"\\x01SUB\\x02{m.group(1)}\\x01/SUB\\x02", s)
    s = re.sub(r"(?<=[A-Za-z0-9)])_([A-Za-z0-9])(?![A-Za-z0-9_])", lambda m: f"\\x01SUB\\x02{m.group(1)}\\x01/SUB\\x02", s)
    s = re.sub(r"(?<=[A-Za-z0-9)])\\^([A-Za-z0-9])(?![A-Za-z0-9_])", lambda m: f"\\x01SUP\\x02{m.group(1)}\\x01/SUP\\x02", s)
    # Strip \\left and \\right delimiters cleanly
    s = re.sub(r"\\\\(?:left|right)\\s*([()\\[\\]|.])", lambda m: "" if m.group(1) == "." else m.group(1), s)
    # Strip remaining simple TeX commands like \\noindent, \\centering, \\small, \\vspace{...}
    s = re.sub(r"\\\\(?:vspace|hspace|vskip|hskip|setlength|renewcommand|newcommand)\\*?\\{[^{}]*\\}(?:\\{[^{}]*\\})?", "", s)
    s = re.sub(r"\\\\[a-zA-Z]+\\*?(?:\\[[^\\]]*\\])?", "", s)
    s = s.replace("{", "").replace("}", "")
    s = html_lib.escape(s)
    s = (
        s.replace("\\x01B\\x02", "<strong>").replace("\\x01/B\\x02", "</strong>")
        .replace("\\x01I\\x02", "<em>").replace("\\x01/I\\x02", "</em>")
        .replace("\\x01C\\x02", "<code>").replace("\\x01/C\\x02", "</code>")
        .replace("\\x01U\\x02", "<u>").replace("\\x01/U\\x02", "</u>")
        .replace("\\x01SUP\\x02", "<sup>").replace("\\x01/SUP\\x02", "</sup>")
        .replace("\\x01SUB\\x02", "<sub>").replace("\\x01/SUB\\x02", "</sub>")
    )
    return re.sub(r"\\s+", " ", s).strip()


def _latex_to_html(tex_text: str) -> str:
    """Clean fallback LaTeX -> academic HTML converter when no TeX binary is installed."""
    # Strip % comments (keeping escaped \\%)
    clean_lines = [re.sub(r"(?<!\\\\)%.*$", "", ln) for ln in tex_text.replace("\\r\\n", "\\n").split("\\n")]
    full = "\\n".join(clean_lines)

    title_m = re.search(r"\\\\title(?:\\[[^\\]]*\\])?\\{([\\s\\S]*?)\\}", full)
    author_m = re.search(r"\\\\author(?:\\[[^\\]]*\\])?\\{([\\s\\S]*?)\\}", full)
    date_m = re.search(r"\\\\date(?:\\[[^\\]]*\\])?\\{([\\s\\S]*?)\\}", full)

    body_m = re.search(r"\\\\begin\\{document\\}([\\s\\S]*?)\\\\end\\{document\\}", full)
    body = body_m.group(1) if body_m else full
    body = re.sub(r"\\\\maketitle\\b", "", body)

    out: list[str] = []
    if title_m:
        out.append(f'<h1 style="text-align:center;font-family:serif;">{_tex_clean_inline(title_m.group(1))}</h1>')
    if author_m:
        author_txt = re.sub(r"\\\\and\\b", " · ", author_m.group(1))
        out.append(f'<p class="meta-line" style="text-align:center;">{_tex_clean_inline(author_txt)}</p>')
    if date_m and date_m.group(1).strip() != r"\\today":
        out.append(f'<p class="meta-line" style="text-align:center;">{_tex_clean_inline(date_m.group(1))}</p>')

    # Extract abstract
    def _repl_abstract(m: re.Match[str]) -> str:
        inner = _tex_clean_inline(m.group(1))
        return f'\\n\\n__HTML_BLOCK__<div class="abstract-box"><strong>Abstract.</strong> {inner}</div>__END_BLOCK__\\n\\n'

    body = re.sub(r"\\\\begin\\{abstract\\}([\\s\\S]*?)\\\\end\\{abstract\\}", _repl_abstract, body)

    # Extract tabular environments
    def _repl_tabular(m: re.Match[str]) -> str:
        raw_tbl = m.group(1)
        raw_tbl = re.sub(r"\\\\(?:toprule|midrule|bottomrule|hline|cline\\{[^{}]*\\})", "", raw_tbl)
        rows = [r.strip() for r in re.split(r"\\\\\\\\", raw_tbl) if r.strip()]
        if not rows:
            return ""
        html_rows: list[str] = ["<table>"]
        for r_idx, r in enumerate(rows):
            cells = [_tex_clean_inline(c) for c in r.split("&")]
            tag = "th" if r_idx == 0 else "td"
            html_rows.append("<tr>" + "".join(f"<{tag}>{c}</{tag}>" for c in cells) + "</tr>")
        html_rows.append("</table>")
        return f"\\n\\n__HTML_BLOCK__{''.join(html_rows)}__END_BLOCK__\\n\\n"

    body = re.sub(r"\\\\begin\\{tabular\\}\\{[^{}]*\\}([\\s\\S]*?)\\\\end\\{tabular\\}", _repl_tabular, body)

    # Extract figure/table captions and strip wrapper begin/end
    body = re.sub(r"\\\\caption\\{([\\s\\S]*?)\\}", lambda m: f'\\n\\n__HTML_BLOCK__<p class="meta-line"><strong>Caption:</strong> {_tex_clean_inline(m.group(1))}</p>__END_BLOCK__\\n\\n', body)
    body = re.sub(r"\\\\begin\\{(?:table|figure)\\*?\\}(?:\\[[^\\]]*\\])?", "", body)
    body = re.sub(r"\\\\end\\{(?:table|figure)\\*?\\}", "", body)

    # Extract itemize / enumerate
    def _repl_list(tag: str):
        def _inner(m: re.Match[str]) -> str:
            parts = re.split(r"\\\\item(?:\\[[^\\]]*\\])?", m.group(1))
            items = [f"<li>{_tex_clean_inline(p)}</li>" for p in parts[1:] if p.strip()]
            return f"\\n\\n__HTML_BLOCK__<{tag}>{''.join(items)}</{tag}>__END_BLOCK__\\n\\n"
        return _inner

    body = re.sub(r"\\\\begin\\{itemize\\}([\\s\\S]*?)\\\\end\\{itemize\\}", _repl_list("ul"), body)
    body = re.sub(r"\\\\begin\\{enumerate\\}([\\s\\S]*?)\\\\end\\{enumerate\\}", _repl_list("ol"), body)

    # Display equations
    def _repl_eq(m: re.Match[str]) -> str:
        return f'\\n\\n__HTML_BLOCK__<div class="math-block">{_tex_clean_inline(m.group(1))}</div>__END_BLOCK__\\n\\n'

    body = re.sub(r"\\\\begin\\{(?:equation|align|gather)\\*?\\}([\\s\\S]*?)\\\\end\\{(?:equation|align|gather)\\*?\\}", _repl_eq, body)
    body = re.sub(r"\\\\\\[([\\s\\S]*?)\\\\\\]", _repl_eq, body)

    # Sections
    sec_num = [0, 0, 0]

    def _repl_sec(m: re.Match[str]) -> str:
        cmd, star, title = m.group(1), m.group(2), _tex_clean_inline(m.group(3))
        if cmd == "section":
            sec_num[0] += 1
            sec_num[1] = 0
            sec_num[2] = 0
            prefix = "" if star else f"{sec_num[0]}. "
            return f"\\n\\n__HTML_BLOCK__<h2>{prefix}{title}</h2>__END_BLOCK__\\n\\n"
        if cmd == "subsection":
            sec_num[1] += 1
            sec_num[2] = 0
            prefix = "" if star else f"{sec_num[0]}.{sec_num[1]} "
            return f"\\n\\n__HTML_BLOCK__<h3>{prefix}{title}</h3>__END_BLOCK__\\n\\n"
        sec_num[2] += 1
        prefix = "" if star else f"{sec_num[0]}.{sec_num[1]}.{sec_num[2]} "
        return f"\\n\\n__HTML_BLOCK__<h4>{prefix}{title}</h4>__END_BLOCK__\\n\\n"

    body = re.sub(r"\\\\(section|subsection|subsubsection)(\\*?)\\{([^{}]+)\\}", _repl_sec, body)

    # Emit blocks & paragraphs
    for chunk in re.split(r"\\n\\s*\\n+", body):
        chunk = chunk.strip()
        if not chunk:
            continue
        if chunk.startswith("__HTML_BLOCK__") and chunk.endswith("__END_BLOCK__"):
            out.append(chunk[len("__HTML_BLOCK__") : -len("__END_BLOCK__")])
        else:
            # Handle chunks that mix inline HTML blocks and text
            parts = re.split(r"(__HTML_BLOCK__[\\s\\S]*?__END_BLOCK__)", chunk)
            for p in parts:
                p = p.strip()
                if not p:
                    continue
                if p.startswith("__HTML_BLOCK__") and p.endswith("__END_BLOCK__"):
                    out.append(p[len("__HTML_BLOCK__") : -len("__END_BLOCK__")])
                else:
                    cleaned = _tex_clean_inline(p)
                    if cleaned:
                        out.append(f"<p>{cleaned}</p>")

    tex_css = _DOC_BASE_CSS + "\\nbody { font-family: serif; font-size: 10.5pt; }\\n"
    return f"<!DOCTYPE html><html><head><meta charset='utf-8'><style>{tex_css}</style></head><body>{''.join(out)}</body></html>"


def _latex_to_pdf_bytes(tex_path: Path) -> bytes:
    """Compile a .tex file via tectonic/xelatex/pdflatex/lualatex if installed, else fallback to PyMuPDF Story."""
    for engine in ("tectonic", "xelatex", "pdflatex", "lualatex"):
        bin_path = shutil.which(engine)
        if not bin_path:
            continue
        try:
            with tempfile.TemporaryDirectory(prefix="vector_studio_tex_") as tmpdir:
                env = os.environ.copy()
                prev_tex = env.get("TEXINPUTS", "")
                env["TEXINPUTS"] = f"{str(tex_path.parent)}{os.pathsep}{prev_tex}"
                if engine == "tectonic":
                    cmd = [bin_path, "--outdir", tmpdir, str(tex_path)]
                else:
                    cmd = [bin_path, "-interaction=nonstopmode", "-halt-on-error", f"-output-directory={tmpdir}", str(tex_path)]
                proc = subprocess.run(cmd, cwd=str(tex_path.parent), env=env, capture_output=True, timeout=25)
                out_pdf = Path(tmpdir) / f"{tex_path.stem}.pdf"
                if proc.returncode == 0 and out_pdf.exists() and out_pdf.stat().st_size > 100:
                    return out_pdf.read_bytes()
        except Exception:
            continue

    tex_text = tex_path.read_text(encoding="utf-8", errors="replace")
    html_str = _latex_to_html(tex_text)
    return _render_html_to_pdf_bytes(html_str, base_dir=tex_path.parent)


def _find_working_chromium() -> str | None:
    """Locate a working Chromium/Chrome/Edge/Brave binary across macOS, Linux, and Windows (cached)."""
    global _CHROMIUM_BIN_CHECKED, _CHROMIUM_BIN_PATH
    if _CHROMIUM_BIN_CHECKED:
        return _CHROMIUM_BIN_PATH
    _CHROMIUM_BIN_CHECKED = True

    candidates: list[str] = []
    sys_name = platform.system().lower()
    if sys_name == "darwin":
        candidates.extend([
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ])
    elif sys_name == "windows":
        for env_k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            base = os.environ.get(env_k, "")
            if base:
                candidates.extend([
                    os.path.join(base, "Google", "Chrome", "Application", "chrome.exe"),
                    os.path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
                    os.path.join(base, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
                ])
    for name in ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "msedge", "brave-browser"):
        found = shutil.which(name)
        if found:
            candidates.append(found)
    # Also check Playwright's cached browser if present
    pw_root = Path.home() / ".cache" / "ms-playwright"
    if pw_root.exists():
        for exe_name in ("chrome", "chrome-headless-shell"):
            for p in sorted(pw_root.glob(f"chromium*/**/{exe_name}"), reverse=True):
                if p.is_file() and os.access(str(p), os.X_OK):
                    candidates.append(str(p))

    seen: set[str] = set()
    for cand in candidates:
        if not cand or cand in seen or not os.path.exists(cand):
            continue
        seen.add(cand)
        try:
            proc = subprocess.run([cand, "--version"], capture_output=True, timeout=4)
            if proc.returncode == 0:
                _CHROMIUM_BIN_PATH = cand
                return cand
        except Exception:
            continue
    return None


def _sanitize_html_for_story(html_text: str) -> str:
    """Make modern web-app HTML/CSS safe for MuPDF Story (strip <script>, resolve CSS vars, drop calc())."""
    # Strip <script> blocks (can be 500KB+ in single-file apps and Story doesn't run JS)
    cleaned = re.sub(r"<script\\b[^>]*>[\\s\\S]*?</script>", "", html_text, flags=re.IGNORECASE)

    # Extract CSS custom properties from :root { --foo: bar; }
    css_vars: dict[str, str] = {}
    for m in re.finditer(r"(--[a-zA-Z0-9_-]+)\\s*:\\s*([^;}{]+);", cleaned):
        name, val = m.group(1).strip(), m.group(2).strip()
        if name not in css_vars and "var(" not in val:
            css_vars[name] = val

    def _clean_style_block(match: re.Match[str]) -> str:
        open_tag, css_body, close_tag = match.group(1), match.group(2), match.group(3)
        # Resolve var(--name, fallback) up to 2 passes
        for _ in range(2):
            def _sub_var(vm: re.Match[str]) -> str:
                vname = vm.group(1).strip()
                fallback = (vm.group(2) or "").strip()
                return css_vars.get(vname, fallback or "inherit")
            css_body = re.sub(r"var\\(\\s*(--[a-zA-Z0-9_-]+)\\s*(?:,\\s*([^)]+))?\\)", _sub_var, css_body)
        # Remove @keyframes blocks (unsupported in MuPDF CSS parser)
        css_body = re.sub(r"@(?:-webkit-)?keyframes\\s+[^{]+\\{(?:[^{}]|\\{[^{}]*\\})*\\}", "", css_body, flags=re.IGNORECASE)
        # Convert linear-gradient(...) backgrounds to their first solid hex/rgb color so white-on-gradient buttons stay readable
        def _grad_to_solid(gm: re.Match[str]) -> str:
            prop, val = gm.group(1), gm.group(2)
            cm = re.search(r"#[0-9a-fA-F]{3,8}|rgba?\\([^)]+\\)", val)
            return f"background-color: {cm.group(0)};" if cm else ""
        css_body = re.sub(r"(background(?:-image)?)\\s*:([^;{}]*linear-gradient\\([^;{}]*);?", _grad_to_solid, css_body, flags=re.IGNORECASE)
        # Drop individual CSS declarations containing calc()/clamp()/env() that can abort MuPDF CSS
        css_body = re.sub(r"[a-zA-Z_-]+\\s*:[^;{}]*(?:calc|clamp|env)\\([^;{}]*;?", "", css_body, flags=re.IGNORECASE)
        # Remove custom property declarations (--foo: ...;)
        css_body = re.sub(r"--[a-zA-Z0-9_-]+\\s*:[^;{}]*;?", "", css_body)
        return f"{open_tag}{css_body}{close_tag}"

    cleaned = re.sub(r"(<style\\b[^>]*>)([\\s\\S]*?)(</style>)", _clean_style_block, cleaned, flags=re.IGNORECASE)
    return cleaned


def _html_to_pdf_bytes(html_path: Path) -> bytes:
    """Render HTML/CSS (including JS apps) via headless Chrome/Edge if available, else CSS-sanitized PyMuPDF Story."""
    chrome_bin = _find_working_chromium()
    if chrome_bin:
        try:
            with tempfile.TemporaryDirectory(prefix="vector_studio_html_") as tmpdir:
                out_pdf = Path(tmpdir) / "rendered.pdf"
                file_url = html_path.resolve().as_uri()
                cmd = [
                    chrome_bin,
                    "--headless=new",
                    "--disable-gpu",
                    "--no-pdf-header-footer",
                    "--virtual-time-budget=3000",
                    f"--print-to-pdf={out_pdf}",
                    file_url,
                ]
                if platform.system().lower() == "linux":
                    cmd.insert(2, "--no-sandbox")
                proc = subprocess.run(cmd, capture_output=True, timeout=25)
                if proc.returncode != 0 or not out_pdf.exists():
                    # Retry with legacy --headless flag for chrome-headless-shell
                    cmd[1] = "--headless"
                    proc = subprocess.run(cmd, capture_output=True, timeout=25)
                if proc.returncode == 0 and out_pdf.exists() and out_pdf.stat().st_size > 200:
                    return out_pdf.read_bytes()
        except Exception:
            pass

    raw_html = html_path.read_text(encoding="utf-8", errors="replace")
    has_own_style = bool(re.search(r"<style\\b", raw_html, re.IGNORECASE))
    sanitized = _sanitize_html_for_story(raw_html)
    css = "body { font-family: sans-serif; margin: 0; }" if has_own_style else _DOC_BASE_CSS
    return _render_html_to_pdf_bytes(sanitized, base_dir=html_path.parent, user_css=css)


def open_as_pdf(file_path: str) -> pymupdf.Document:
    p = Path(file_path)
    ext = p.suffix.lower()
    if ext == ".svg":
        raw_doc = pymupdf.open(file_path)
        pdf_bytes = raw_doc.convert_to_pdf()
        raw_doc.close()
        return pymupdf.open("pdf", pdf_bytes)
    if ext in (".html", ".htm"):
        pdf_bytes = _html_to_pdf_bytes(p)
        return pymupdf.open("pdf", pdf_bytes)
    if ext in (".md", ".markdown"):
        md_text = p.read_text(encoding="utf-8", errors="replace")
        html_text = _markdown_to_html(md_text)
        pdf_bytes = _render_html_to_pdf_bytes(html_text, base_dir=p.parent, user_css=_DOC_BASE_CSS)
        return pymupdf.open("pdf", pdf_bytes)
    if ext == ".tex":
        pdf_bytes = _latex_to_pdf_bytes(p)
        return pymupdf.open("pdf", pdf_bytes)
    # Read into memory so cached documents never hold OS file locks (critical on Windows when scripts re-render PDFs!)
    if p.stat().st_size <= 100 * 1024 * 1024:
        return pymupdf.open("pdf", p.read_bytes())
    return pymupdf.open(file_path)


def sample_bg_color(page: pymupdf.Page, rect: pymupdf.Rect, pix: pymupdf.Pixmap | None = None, scale: float = 1.0) -> str:
    """Sample pixels just outside the corners of rect to estimate local background color."""
    try:
        pr = page.rect
        if pix is not None:
            pw, ph = pix.width, pix.height
            pts = [
                (rect.x0 - 1.5, rect.y0 - 1.5),
                (rect.x1 + 1.5, rect.y0 - 1.5),
                (rect.x0 - 1.5, rect.y1 + 1.5),
                (rect.x1 + 1.5, rect.y1 + 1.5),
                ((rect.x0 + rect.x1) * 0.5, rect.y0 - 2.0),
                ((rect.x0 + rect.x1) * 0.5, rect.y1 + 2.0),
            ]
            samples: list[tuple[int, int, int]] = []
            for x, y in pts:
                ix = int(round((x - pr.x0) * scale))
                iy = int(round((y - pr.y0) * scale))
                if 0 <= ix < pw and 0 <= iy < ph:
                    px = pix.pixel(ix, iy)
                    samples.append((px[0], px[1], px[2]))
            if samples:
                samples.sort(key=lambda c: c[0] + c[1] + c[2])
                chosen = samples[len(samples) // 2]
                return f"#{chosen[0]:02x}{chosen[1]:02x}{chosen[2]:02x}"
    except Exception:
        pass
    return "#ffffff"


def line_angle_deg(dir_vec: tuple[float, float] | list[float]) -> float:
    dx, dy = float(dir_vec[0]), float(dir_vec[1])
    deg = math.degrees(math.atan2(-dy, dx))
    for cardinal in (0.0, 90.0, -90.0, 180.0, -180.0):
        if abs(deg - cardinal) < 2.0:
            return 0.0 if abs(cardinal) == 180.0 else cardinal
    return round(deg, 1)


def is_bold_font(font_name: str, flags: int) -> bool:
    low = font_name.lower()
    if "bold" in low or "black" in low or "heavy" in low or "semibold" in low or "demi" in low:
        return True
    return bool(flags & 16)


def is_italic_font(font_name: str, flags: int) -> bool:
    low = font_name.lower()
    if "italic" in low or "oblique" in low or "slant" in low:
        return True
    return bool(flags & 2)


def classify_text_role(text: str, size: float, bold: bool, bbox: list[float], page_w: float, page_h: float, median_size: float) -> str:
    stripped = text.strip()
    if len(stripped) == 1 and stripped.isalpha() and bold and size >= median_size * 1.15:
        return "panel_label"
    if (size >= median_size * 1.25 and len(stripped) > 2) or (bbox[1] < page_h * 0.09 and bold and len(stripped) > 6):
        return "heading"
    if abs(bbox[2] - bbox[0]) < abs(bbox[3] - bbox[1]) * 0.6 and len(stripped) > 3:
        return "axis_label"
    return "text"


_LIST_ITEM_RE = re.compile(r"^(?:[•·▪◦‣⁃–—\\-*]|\\d+[.)]|[a-zA-Z][.)])\\s+")


def _dominant_span_style(rich_spans: list[dict[str, Any]]) -> dict[str, Any]:
    """Pick the representative text style (weighted by character length across identical style tuples)."""
    buckets: dict[tuple[str, float, bool, bool, str], tuple[int, dict[str, Any]]] = {}
    for sp in rich_spans:
        length = max(1, int(sp["end"]) - int(sp["start"]))
        key = (
            str(sp["fontName"]),
            round(float(sp["fontSize"]), 1),
            bool(sp["bold"]),
            bool(sp["italic"]),
            str(sp["color"]),
        )
        prev_len, prev_sp = buckets.get(key, (0, sp))
        buckets[key] = (prev_len + length, prev_sp)
    best = max(buckets.values(), key=lambda pair: pair[0])[1]
    return best


def _should_merge_paragraph_lines(prev_item: dict[str, Any], cur_item: dict[str, Any], page_w: float) -> bool:
    """Determine whether two consecutive lines in the same block belong to one wrapped prose paragraph."""
    if abs(float(prev_item["angle"])) >= 1.0 or abs(float(cur_item["angle"])) >= 1.0:
        return False

    pb = prev_item["bbox"]
    cb = cur_item["bbox"]
    prev_w = pb[2] - pb[0]
    cur_w = cb[2] - cb[0]
    prev_fs = max(1.0, float(prev_item["fontSize"]))
    cur_fs = max(1.0, float(cur_item["fontSize"]))

    # Must have similar body font size (never merge heading into body paragraph)
    if max(prev_fs, cur_fs) / min(prev_fs, cur_fs) > 1.15:
        return False

    # Normal prose line leading (not a separate paragraph separated by blank gap, not same-row columns)
    gap_y = cb[1] - pb[3]
    if gap_y < -2.5 or gap_y > max(prev_fs * 0.95, 9.0):
        return False
    # Must be genuinely on the next line below, not side-by-side
    if cb[1] <= pb[1] + prev_fs * 0.45:
        return False

    # Never merge a new bullet / numbered list item into the previous line
    cur_txt = str(cur_item["text"]).strip()
    if _LIST_ITEM_RE.match(cur_txt):
        return False

    # Don't merge purely bold short headings into regular body prose
    prev_all_bold = all(sp["bold"] for sp in prev_item.get("_spans", [])) if prev_item.get("_spans") else prev_item["bold"]
    cur_all_bold = all(sp["bold"] for sp in cur_item.get("_spans", [])) if cur_item.get("_spans") else cur_item["bold"]
    if prev_all_bold and not cur_all_bold and prev_w < page_w * 0.58:
        return False

    # Require previous line to look like a real wrapped prose line (keeps plot legends, bar labels, and short ticks separate!)
    min_prose_w = max(145.0, min(220.0, page_w * 0.34))
    if not prev_item.get("_isParagraph") and prev_w < min_prose_w:
        return False

    # Check horizontal alignment: left-aligned, hanging-indent list continuation, or centered wide lines
    left_aligned = abs(cb[0] - pb[0]) <= max(8.0, prev_fs * 0.85)
    prev_is_list = bool(_LIST_ITEM_RE.match(str(prev_item["text"]).strip()))
    hanging_indent = prev_is_list and 0.0 <= (cb[0] - pb[0]) <= 26.0
    prev_cx = (pb[0] + pb[2]) * 0.5
    cur_cx = (cb[0] + cb[2]) * 0.5
    centered_prose = abs(cur_cx - prev_cx) <= 10.0 and prev_w >= 140.0 and cur_w >= 40.0
    if not (left_aligned or hanging_indent or centered_prose):
        return False

    return True


def extract_text_elements(page: pymupdf.Page, pix: pymupdf.Pixmap | None, scale: float) -> list[dict[str, Any]]:
    raw_dict = page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)
    pr = page.rect
    items: list[dict[str, Any]] = []

    for block in raw_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
        block_line_items: list[dict[str, Any]] = []
        for line in block.get("lines", []):
            spans = [s for s in line.get("spans", []) if s.get("text", "").strip()]
            if not spans:
                continue
            groups: list[list[dict[str, Any]]] = []
            for s in spans:
                if not groups:
                    groups.append([s])
                    continue
                prev = groups[-1][-1]
                prev_box = prev["bbox"]
                cur_box = s["bbox"]
                min_sz = max(1.0, min(float(prev["size"]), float(s["size"])))
                max_sz = max(float(prev["size"]), float(s["size"]))
                # Symmetric size check so inline 9pt <code> inside 10.5pt prose never splits mid-sentence!
                same_size = (max_sz / min_sz) <= 1.35 or abs(max_sz - min_sz) <= 2.2
                gap = cur_box[0] - prev_box[2]
                max_gap = max(max_sz * 1.15, 7.0)
                vert_overlap = min(prev_box[3], cur_box[3]) - max(prev_box[1], cur_box[1]) > 0
                if same_size and vert_overlap and -2.5 <= gap <= max_gap:
                    groups[-1].append(s)
                else:
                    groups.append([s])

            angle = line_angle_deg(line.get("dir", (1.0, 0.0)))
            line_chunks: list[dict[str, Any]] = []
            for grp in groups:
                parts: list[str] = []
                rich_spans: list[dict[str, Any]] = []
                cur_pos = 0
                for idx, sp in enumerate(grp):
                    txt = sp["text"]
                    pad_before = 0.0
                    if idx > 0:
                        prev_sp = grp[idx - 1]
                        gap = sp["bbox"][0] - prev_sp["bbox"][2]
                        est_space = max(2.2, float(prev_sp["size"]) * 0.27)
                        if gap > prev_sp["size"] * 0.16 and parts and not parts[-1].endswith(" ") and not txt.startswith(" "):
                            parts.append(" ")
                            if rich_spans:
                                rich_spans[-1]["end"] += 1
                            cur_pos += 1
                            pad_before = max(0.0, gap - est_space)
                        elif gap > 0.4:
                            # Preserve CSS inline padding (e.g., <code> padding or <li> bullet indent) even when prev ended with space
                            pad_before = gap
                    span_start = cur_pos
                    parts.append(txt)
                    cur_pos += len(txt)
                    fn = str(sp.get("font", ""))
                    fl = int(sp.get("flags", 0))
                    rich_spans.append(
                        {
                            "start": span_start,
                            "end": cur_pos,
                            "fontName": fn,
                            "fontSize": round(float(sp["size"]), 2),
                            "bold": is_bold_font(fn, fl),
                            "italic": is_italic_font(fn, fl),
                            "color": rgb_int_to_hex(int(sp.get("color", 0))),
                            "padBefore": round(pad_before, 2),
                        }
                    )

                raw_joined = "".join(parts)
                lead_trim = len(raw_joined) - len(raw_joined.lstrip())
                full_text = raw_joined.strip()
                if not full_text:
                    continue
                if lead_trim > 0 or len(full_text) != len(raw_joined):
                    adj_spans: list[dict[str, Any]] = []
                    max_end = len(full_text)
                    for rs in rich_spans:
                        ns = max(0, rs["start"] - lead_trim)
                        ne = min(max_end, rs["end"] - lead_trim)
                        if ne > ns:
                            adj_spans.append({**rs, "start": ns, "end": ne})
                    rich_spans = adj_spans

                x0 = min(sp["bbox"][0] for sp in grp)
                y0 = min(sp["bbox"][1] for sp in grp)
                x1 = max(sp["bbox"][2] for sp in grp)
                y1 = max(sp["bbox"][3] for sp in grp)
                dom = _dominant_span_style(rich_spans)
                # Use the first span's baseline for horizontal origin so multi-span lines align accurately
                first_origin = grp[0].get("origin", [x0, y1])
                bbox = [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]
                rect = pymupdf.Rect(x0, y0, x1, y1)
                bg = sample_bg_color(page, rect, pix, scale)
                line_chunks.append(
                    {
                        "text": full_text,
                        "bbox": bbox,
                        "origin": [round(float(x0), 2), round(float(first_origin[1]), 2)],
                        "fontSize": dom["fontSize"],
                        "fontName": dom["fontName"],
                        "bold": dom["bold"],
                        "italic": dom["italic"],
                        "color": dom["color"],
                        "angle": angle,
                        "bgColor": bg,
                        "_spans": rich_spans,
                        "_isParagraph": False,
                        "_lineCount": 1,
                        "_lineHeight": round(float(dom["fontSize"]) * 1.32, 2),
                        "_lineWidth": round(x1 - x0, 2),
                        "_lastOriginY": float(first_origin[1]),
                    }
                )

            # Merge consecutive wrapped prose lines (including across artificial MuPDF block splits!)
            target_list = block_line_items if block_line_items else items
            if len(line_chunks) == 1 and target_list and _should_merge_paragraph_lines(target_list[-1], line_chunks[0], pr.width):
                prev_it = target_list[-1]
                cur_it = line_chunks[0]
                join_sep = "" if (prev_it["text"].endswith("-") and cur_it["text"][:1].isalpha()) else " "
                offset = len(prev_it["text"]) + len(join_sep)
                if join_sep and prev_it["_spans"]:
                    prev_it["_spans"][-1]["end"] += len(join_sep)
                prev_it["text"] = prev_it["text"] + join_sep + cur_it["text"]
                for rs in cur_it["_spans"]:
                    prev_it["_spans"].append({**rs, "start": rs["start"] + offset, "end": rs["end"] + offset})

                pb = prev_it["bbox"]
                cb = cur_it["bbox"]
                nx0, ny0 = min(pb[0], cb[0]), min(pb[1], cb[1])
                nx1, ny1 = max(pb[2], cb[2]), max(pb[3], cb[3])
                prev_it["bbox"] = [round(nx0, 2), round(ny0, 2), round(nx1, 2), round(ny1, 2)]
                step_y = cur_it["_lastOriginY"] - prev_it["_lastOriginY"]
                prev_cnt = prev_it["_lineCount"]
                if step_y > 2.0:
                    if prev_cnt == 1:
                        prev_it["_lineHeight"] = round(step_y, 2)
                    else:
                        prev_it["_lineHeight"] = round((prev_it["_lineHeight"] * (prev_cnt - 1) + step_y) / prev_cnt, 2)
                prev_it["_lineCount"] = prev_cnt + 1
                prev_it["_lastOriginY"] = cur_it["_lastOriginY"]
                prev_it["_isParagraph"] = True
                prev_it["_lineWidth"] = round(nx1 - nx0, 2)
                dom = _dominant_span_style(prev_it["_spans"])
                prev_it["fontSize"] = dom["fontSize"]
                prev_it["fontName"] = dom["fontName"]
                prev_it["bold"] = dom["bold"]
                prev_it["italic"] = dom["italic"]
                prev_it["color"] = dom["color"]
            else:
                block_line_items.extend(line_chunks)

        items.extend(block_line_items)

    sizes = sorted(it["fontSize"] for it in items)
    median_size = sizes[len(sizes) // 2] if sizes else 8.0
    for idx, it in enumerate(items):
        it["id"] = f"t{idx}"
        it["role"] = classify_text_role(
            it["text"], it["fontSize"], it["bold"], it["bbox"], pr.width, pr.height, median_size
        )
    return items


def _extract_polyline_points(items_list: list[Any], max_points: int = 40) -> list[list[float]]:
    """Extract a simplified list of [x, y] points along a vector drawing path for accurate click hit-testing."""
    pts: list[tuple[float, float]] = []
    for item in items_list:
        if not item:
            continue
        op = item[0]
        if op == "l" and len(item) >= 3:
            p0, p1 = item[1], item[2]
            if not pts or abs(pts[-1][0] - p0.x) > 0.5 or abs(pts[-1][1] - p0.y) > 0.5:
                pts.append((float(p0.x), float(p0.y)))
            pts.append((float(p1.x), float(p1.y)))
        elif op == "c" and len(item) >= 5:
            p0, p3 = item[1], item[4]
            if not pts:
                pts.append((float(p0.x), float(p0.y)))
            pts.append((float(p3.x), float(p3.y)))
    if len(pts) <= max_points:
        return [[round(x, 1), round(y, 1)] for x, y in pts]
    step = (len(pts) - 1) / (max_points - 1)
    sampled = [pts[int(round(i * step))] for i in range(max_points)]
    return [[round(x, 1), round(y, 1)] for x, y in sampled]


def _is_nearly_white(hex_color: str | None) -> bool:
    if not hex_color:
        return False
    r, g, b = hex_to_rgb_tuple(hex_color)
    return r > 0.96 and g > 0.96 and b > 0.96


def extract_graphic_elements(
    page: pymupdf.Page,
    text_items: list[dict[str, Any]],
    pix: pymupdf.Pixmap,
    scale: float,
) -> list[dict[str, Any]]:
    """Extract selectable non-text elements: legends, bars, shapes, brackets, error bars, curves, axes, and images."""
    pr = page.rect
    page_area = max(1.0, pr.width * pr.height)
    elements: list[dict[str, Any]] = []
    seen_rects: list[pymupdf.Rect] = []

    def is_dup(rect: pymupdf.Rect, tol: float = 3.0) -> bool:
        for s in seen_rects:
            if (
                abs(rect.x0 - s.x0) < tol
                and abs(rect.y0 - s.y0) < tol
                and abs(rect.x1 - s.x1) < tol
                and abs(rect.y1 - s.y1) < tol
            ):
                return True
        return False

    def texts_inside(rect: pymupdf.Rect) -> list[str]:
        out: list[str] = []
        for t in text_items:
            tb = pymupdf.Rect(t["bbox"])
            inter = rect & tb
            if not inter.is_empty and (inter.get_area() / max(1e-3, tb.get_area())) >= 0.55:
                out.append(t["text"])
        return out

    # 1. Embedded raster images (microscopy panels, heatmaps, icons)
    try:
        for img in page.get_image_info(xrefs=True):
            r = img.get("bbox")
            if not r:
                continue
            rect = pymupdf.Rect(r)
            if rect.width < 12 or rect.height < 12 or rect.get_area() > page_area * 0.9:
                continue
            if is_dup(rect):
                continue
            seen_rects.append(rect)
            elements.append(
                {
                    "id": f"g{len(elements)}",
                    "elementType": "image",
                    "label": f"Image ({int(round(rect.width))}×{int(round(rect.height))} pt)",
                    "bbox": [round(rect.x0, 2), round(rect.y0, 2), round(rect.x1, 2), round(rect.y1, 2)],
                    "bgColor": sample_bg_color(page, rect, pix, scale),
                    "fillColor": None,
                    "strokeColor": None,
                    "containedTexts": texts_inside(rect)[:8],
                }
            )
    except Exception:
        pass

    # 2. Vector drawings: legends, colored bars/shapes, schematic boxes, brackets, error bars, curves, axes
    try:
        drawings = page.get_drawings()
    except Exception:
        drawings = []

    # Pre-collect short horizontal cap lines so we can merge them with vertical error-bar stems
    short_caps: list[pymupdf.Rect] = []
    for dr in drawings:
        r = dr.get("rect")
        if r is None:
            continue
        rect = pymupdf.Rect(r)
        if 3.0 <= rect.width <= 14.0 and rect.height <= 1.5 and dr.get("color") is not None:
            short_caps.append(rect)

    for dr in drawings:
        r = dr.get("rect")
        if r is None:
            continue
        rect = pymupdf.Rect(r)
        w, h = rect.width, rect.height
        area = w * h

        # Skip full-page canvas backgrounds and tiny tick marks (< 6 pt in both dims)
        if area > page_area * 0.60:
            continue
        if max(w, h) < 7.0:
            continue

        fill_hex = rgb_tuple_to_hex(dr.get("fill"))
        stroke_hex = rgb_tuple_to_hex(dr.get("color"))
        if not fill_hex and not stroke_hex:
            continue

        # Skip invisible white subplot background rectangles (white fill, no stroke)
        if _is_nearly_white(fill_hex) and not stroke_hex:
            continue

        items_list = dr.get("items", [])
        contained = texts_inside(rect)
        el_type: str | None = None
        label = ""
        target_rect = rect

        # A. Framed Legend / Callout Box (white or transparent fill; colored cards with text fall through to B as recolorable shapes!)
        if (
            stroke_hex
            and (fill_hex is None or _is_nearly_white(fill_hex))
            and w >= 24
            and h >= 14
            and area <= page_area * 0.25
            and 2 <= len(contained) <= 22
        ):
            el_type = "legend"
            preview = " / ".join(contained[:3])
            if len(contained) > 3:
                preview += f" (+{len(contained) - 3})"
            label = f"Legend/Box: {preview[:44]}"

        # B. Colored filled bar / schematic box / badge
        elif fill_hex and not _is_nearly_white(fill_hex) and w >= 9 and h >= 7 and area <= page_area * 0.22:
            if len(contained) >= 1:
                el_type = "shape"
                label = f"Box: {contained[0][:36]}"
            elif h > w * 1.1 or (w >= 12 and h >= 12):
                el_type = "bar"
                label = f"Bar ({int(round(w))}×{int(round(h))} pt)"
            else:
                el_type = "shape"
                label = f"Shape ({int(round(w))}×{int(round(h))} pt)"

        # C. Error bar (vertical stem with matching horizontal caps or short vertical stroke 8..45 pt)
        elif not fill_hex and stroke_hex and len(items_list) == 1 and w <= 1.5 and 8.0 <= h <= 45.0:
            merged = pymupdf.Rect(rect)
            has_cap = False
            for cap in short_caps:
                if abs((cap.x0 + cap.x1) * 0.5 - (rect.x0 + rect.x1) * 0.5) <= 2.5 and (
                    abs(cap.y0 - rect.y0) <= 2.0 or abs(cap.y0 - rect.y1) <= 2.0
                ):
                    merged |= cap
                    has_cap = True
            if has_cap:
                el_type = "error_bar"
                target_rect = merged
                label = f"Error bar ({int(round(merged.height))} pt)"
            else:
                el_type = "bracket"
                label = f"Vertical line ({int(round(h))} pt)"

        # D. Axis spine (long thin single line > 45 pt)
        elif not fill_hex and stroke_hex and len(items_list) == 1 and (w <= 1.5 or h <= 1.5) and max(w, h) > 45.0:
            el_type = "axis"
            orient = "Y-axis / line" if h > w else "X-axis / line"
            label = f"{orient} ({int(round(max(w, h)))} pt)"

        # E. Significance bracket or short multi-segment line/arrow
        elif not fill_hex and stroke_hex and 2 <= len(items_list) <= 6 and max(w, h) >= 14.0 and area <= page_area * 0.14:
            el_type = "bracket"
            label = f"Bracket/Line ({int(round(w))}×{int(round(h))} pt)"

        # F. Plotted data series curve (multi-segment colored stroke path)
        elif not fill_hex and stroke_hex and len(items_list) > 6 and w >= 18 and h >= 10:
            el_type = "curve"
            label = f"Series Curve ({stroke_hex}, {int(round(w))}×{int(round(h))} pt)"

        # G. Any remaining medium graphic/line >= 12 pt
        elif stroke_hex and max(w, h) >= 12.0 and area <= page_area * 0.15:
            el_type = "shape"
            label = f"Graphic ({int(round(w))}×{int(round(h))} pt)"

        if not el_type:
            continue

        pad_x = 3.0 if target_rect.width < 4 else (1.5 if el_type == "legend" else 1.0)
        pad_y = 3.0 if target_rect.height < 4 else (1.5 if el_type == "legend" else 1.0)
        padded = pymupdf.Rect(
            max(pr.x0, target_rect.x0 - pad_x),
            max(pr.y0, target_rect.y0 - pad_y),
            min(pr.x1, target_rect.x1 + pad_x),
            min(pr.y1, target_rect.y1 + pad_y),
        )
        if is_dup(padded):
            continue
        seen_rects.append(padded)

        poly_pts = _extract_polyline_points(items_list) if el_type == "curve" else None
        elem_entry: dict[str, Any] = {
            "id": f"g{len(elements)}",
            "elementType": el_type,
            "label": label,
            "bbox": [round(padded.x0, 2), round(padded.y0, 2), round(padded.x1, 2), round(padded.y1, 2)],
            "bgColor": sample_bg_color(page, padded, pix, scale),
            "fillColor": fill_hex,
            "strokeColor": stroke_hex,
            "containedTexts": contained[:12],
        }
        if poly_pts and len(poly_pts) >= 2:
            elem_entry["points"] = poly_pts
        elements.append(elem_entry)
        if len(elements) >= 110:
            break

    return elements


def render_page_png_base64(page: pymupdf.Page, dpi: int = 220, max_dim: int = 4400) -> tuple[str, int, int, float, pymupdf.Pixmap]:
    pr = page.rect
    scale = dpi / 72.0
    if max(pr.width, pr.height) * scale > max_dim:
        scale = max_dim / max(pr.width, pr.height)
    mat = pymupdf.Matrix(scale, scale)
    pix = page.get_pixmap(matrix=mat, alpha=False)
    png_bytes = pix.tobytes("png")
    b64 = base64.b64encode(png_bytes).decode("ascii")
    return b64, pix.width, pix.height, scale, pix


def _strip_subset_prefix(font_name: str) -> str:
    if "+" in font_name:
        prefix, rest = font_name.split("+", 1)
        if len(prefix) == 6 and prefix.isalpha():
            return rest
    return font_name


def extract_page_embedded_fonts(src_doc: pymupdf.Document, page_index: int) -> list[tuple[str, pymupdf.Font]]:
    """Extract embedded TrueType/OpenType fonts from the source PDF page to preserve exact glyph metrics & appearance."""
    fonts: list[tuple[str, pymupdf.Font]] = []
    try:
        page = src_doc[page_index]
        for f in page.get_fonts(full=True):
            xref = f[0]
            raw_name = str(f[3] or "")
            clean_name = _strip_subset_prefix(raw_name)
            try:
                _, _, _, buf = src_doc.extract_font(xref)
                if buf and len(buf) > 256:
                    fonts.append((clean_name, pymupdf.Font(fontbuffer=buf)))
            except Exception:
                continue
    except Exception:
        pass
    return fonts


def _norm_font_key(font_name: str) -> str:
    clean = _strip_subset_prefix(font_name or "").lower()
    return re.sub(r"[\\s\\-_]+", "", clean)


def _font_family(font_name: str | None) -> str:
    key = _norm_font_key(font_name or "")
    if not key:
        return "sans"
    if any(k in key for k in ("mono", "cour", "consol", "menlo", "fira", "code", "fixed", "cmtt", "cascadia", "inconsolata", "jetbrains", "hack", "typewriter")):
        return "mono"
    if any(k in key for k in ("serif", "times", "tiro", "tibo", "tiit", "tibi", "georgia", "garamond", "palatino", "cambria", "cmr", "lmroman", "charter", "minion", "baskerville", "nimbusroman", "bookman", "century", "stix")):
        return "serif"
    return "sans"


def _select_embedded_candidates(
    embedded_fonts: list[tuple[str, pymupdf.Font]],
    font_name: str | None,
    bold: bool,
    italic: bool,
) -> list[pymupdf.Font]:
    """Order extracted embedded PDF fonts by normalized name, font family (mono/serif/sans), and bold/italic style."""
    if not embedded_fonts:
        return []
    target_key = _norm_font_key(font_name or "")
    target_fam = _font_family(font_name) if font_name else None
    target_root = re.sub(r"(regular|roman|book|medium|normal|bold|italic|oblique|slant|semibold|demi|light|black|heavy)+$", "", target_key)

    scored: list[tuple[int, pymupdf.Font]] = []
    for name, fobj in embedded_fonts:
        low = name.lower()
        key = _norm_font_key(name)
        fam = _font_family(name)
        # Never let a sans font hijack a monospace or serif font (or vice versa)
        if target_fam is not None and fam != target_fam:
            continue
        f_bold = any(k in low for k in ("bold", "black", "heavy", "semibold", "demi"))
        f_ital = any(k in low for k in ("italic", "oblique", "slant"))
        if f_bold != bold or f_ital != italic:
            continue
        score = 60
        if target_key and key == target_key:
            score += 200
        elif target_root and len(target_root) >= 3 and key.startswith(target_root):
            score += 100
        scored.append((score, fobj))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [fobj for _, fobj in scored]


@lru_cache(maxsize=24)
def _choose_font_pair(bold: bool, italic: bool, family: str = "sans") -> tuple[pymupdf.Font, pymupdf.Font, pymupdf.Font]:
    if family == "mono":
        if bold and italic:
            primary_code, fallback_code = "cobi", "cascadiab"
        elif bold:
            primary_code, fallback_code = "cobo", "cascadiab"
        elif italic:
            primary_code, fallback_code = "coit", "cascadia"
        else:
            primary_code, fallback_code = "cour", "cascadia"
        try:
            primary = pymupdf.Font(primary_code)
        except Exception:
            primary = pymupdf.Font("cour")
        try:
            mono = pymupdf.Font(fallback_code)
        except Exception:
            mono = primary
        try:
            fallback = pymupdf.Font("math")
        except Exception:
            fallback = mono
        return primary, mono, fallback

    if family == "serif":
        if bold and italic:
            primary_code = "tibi"
        elif bold:
            primary_code = "tibo"
        elif italic:
            primary_code = "tiit"
        else:
            primary_code = "tiro"
        try:
            primary = pymupdf.Font(primary_code)
        except Exception:
            primary = pymupdf.Font("tiro")
        try:
            fallback = pymupdf.Font("math")
        except Exception:
            fallback = pymupdf.Font("notos")
        try:
            mono = pymupdf.Font("notosbo" if bold else "notos")
        except Exception:
            mono = fallback
        return primary, fallback, mono

    if bold and italic:
        primary_code = "notosbi"
    elif bold:
        primary_code = "notosbo"
    elif italic:
        primary_code = "notosit"
    else:
        primary_code = "notos"
    try:
        primary = pymupdf.Font(primary_code)
    except Exception:
        primary = pymupdf.Font("hebo" if bold else "helv")
    try:
        fallback = pymupdf.Font("math")
    except Exception:
        fallback = pymupdf.Font("helv")
    try:
        mono = pymupdf.Font("cascadiab" if bold else "cascadia")
    except Exception:
        mono = fallback
    return primary, fallback, mono


@lru_cache(maxsize=1)
def _get_cjk_font() -> pymupdf.Font | None:
    try:
        return pymupdf.Font("cjk")
    except Exception:
        return None


def _split_font_runs(
    text: str,
    embedded_candidates: list[pymupdf.Font],
    primary: pymupdf.Font,
    fallback: pymupdf.Font,
    mono: pymupdf.Font,
) -> list[tuple[pymupdf.Font, str]]:
    runs: list[tuple[pymupdf.Font, str]] = []
    cjk_font: pymupdf.Font | None = None
    cjk_checked = False
    for ch in text:
        code = ord(ch)
        chosen: pymupdf.Font | None = None
        for emb in embedded_candidates:
            if emb.has_glyph(code):
                chosen = emb
                break
        if chosen is None:
            if primary.has_glyph(code):
                chosen = primary
            elif fallback.has_glyph(code):
                chosen = fallback
            elif mono.has_glyph(code):
                chosen = mono
            else:
                if not cjk_checked:
                    cjk_font = _get_cjk_font()
                    cjk_checked = True
                if cjk_font is not None and cjk_font.has_glyph(code):
                    chosen = cjk_font
                else:
                    chosen = embedded_candidates[0] if embedded_candidates else primary
        if runs and runs[-1][0] is chosen:
            runs[-1] = (chosen, runs[-1][1] + ch)
        else:
            runs.append((chosen, ch))
    return runs


def measure_text_width(
    text: str,
    fontsize: float,
    bold: bool,
    italic: bool,
    embedded_candidates: list[pymupdf.Font] | None = None,
) -> float:
    primary, fallback, mono = _choose_font_pair(bold, italic)
    runs = _split_font_runs(text, embedded_candidates or [], primary, fallback, mono)
    total = 0.0
    for font_obj, run_text in runs:
        total += font_obj.text_length(run_text, fontsize=fontsize)
    return total


def draw_unicode_text(
    page: pymupdf.Page,
    origin: tuple[float, float],
    text: str,
    fontsize: float,
    bold: bool,
    italic: bool,
    color_hex: str,
    angle: float = 0.0,
    embedded_candidates: list[pymupdf.Font] | None = None,
    align: str = "left",
    align_box: tuple[float, float] | None = None,
    font_name: str | None = None,
    underline: bool = False,
    script: str = "normal",
) -> None:
    if not text:
        return
    primary, fallback, mono = _choose_font_pair(bold, italic, _font_family(font_name))
    rgb = hex_to_rgb_tuple(color_hex)
    pr = page.rect
    eff_fs = fontsize * 0.68 if script in ("super", "sub") else fontsize
    script_dy = -fontsize * 0.36 if script == "super" else (fontsize * 0.22 if script == "sub" else 0.0)
    base_ox, base_oy = float(origin[0]), float(origin[1]) + script_dy
    lines = text.replace("\\r\\n", "\\n").replace("\\r", "\\n").split("\\n")
    line_height = eff_fs * 1.25

    tw = pymupdf.TextWriter(pr, color=rgb)
    anchor_pos = pymupdf.Point(base_ox, base_oy)
    underline_segments: list[tuple[float, float, float]] = []

    for line_idx, line_text in enumerate(lines):
        if not line_text:
            continue
        runs = _split_font_runs(line_text, embedded_candidates or [], primary, fallback, mono)
        line_w = sum(f.text_length(rt, fontsize=eff_fs) for f, rt in runs)

        ox = base_ox
        oy = base_oy + line_idx * line_height

        # Per-line alignment for horizontal text
        if abs(angle) <= 0.5:
            if align_box is not None and align in ("center", "right"):
                box_l, box_r = align_box
                if align == "center":
                    ox = (box_l + box_r) * 0.5 - line_w * 0.5
                else:
                    ox = box_r - line_w
            elif align_box is None and align in ("center", "right"):
                if align == "center":
                    ox = base_ox - line_w * 0.5
                else:
                    ox = base_ox - line_w

            # Prevent horizontal lines from getting silently clipped off page edges
            max_x = max(pr.x0 + 1.0, pr.x1 - line_w - 1.0)
            ox = max(pr.x0 + 1.0, min(ox, max_x))
            oy = max(pr.y0 + eff_fs * 0.85, min(oy, pr.y1 - 1.0))

        cur_pos = pymupdf.Point(ox, oy)
        for font_obj, run_text in runs:
            res = tw.append(cur_pos, run_text, font=font_obj, fontsize=eff_fs)
            cur_pos = res[1]
        if underline and line_w > 0.5:
            underline_segments.append((ox, oy + eff_fs * 0.14, line_w))

    if abs(angle) > 0.5:
        morph = (anchor_pos, pymupdf.Matrix(angle))
        tw.write_text(page, color=rgb, morph=morph)
        if underline_segments:
            rad = math.radians(-angle)
            ca, sa = math.cos(rad), math.sin(rad)
            uw = max(0.5, eff_fs * 0.075)
            for ux, uy, ulw in underline_segments:
                dx0, dy0 = ux - base_ox, uy - base_oy
                p1 = pymupdf.Point(base_ox + dx0 * ca - dy0 * sa, base_oy + dx0 * sa + dy0 * ca)
                dx1, dy1 = (ux + ulw) - base_ox, uy - base_oy
                p2 = pymupdf.Point(base_ox + dx1 * ca - dy1 * sa, base_oy + dx1 * sa + dy1 * ca)
                page.draw_line(p1, p2, color=rgb, width=uw, overlay=True)
    else:
        tw.write_text(page, color=rgb)
        if underline_segments:
            uw = max(0.5, eff_fs * 0.075)
            for ux, uy, ulw in underline_segments:
                page.draw_line(pymupdf.Point(ux, uy), pymupdf.Point(ux + ulw, uy), color=rgb, width=uw, overlay=True)


def _find_matching_orig_text(orig_texts: list[dict[str, Any]], op: dict[str, Any]) -> dict[str, Any] | None:
    op_id = op.get("id")
    if op_id:
        for t in orig_texts:
            if t.get("id") == op_id:
                return t
    b = op.get("bbox")
    if b and len(b) == 4:
        r = pymupdf.Rect(b)
        best, best_iou = None, 0.0
        for t in orig_texts:
            tr = pymupdf.Rect(t["bbox"])
            inter = r & tr
            if inter.is_empty:
                continue
            union = r.get_area() + tr.get_area() - inter.get_area()
            iou = inter.get_area() / max(1e-6, union)
            if iou > best_iou:
                best_iou, best = iou, t
        if best_iou >= 0.65:
            return best
    return None


def _build_styled_runs_for_edit(
    orig_el: dict[str, Any],
    new_text: str,
    op: dict[str, Any],
) -> list[dict[str, Any]]:
    """Map new_text onto orig_el's per-character span styles via difflib, applying explicit Inspector overrides."""
    orig_text = str(orig_el.get("text", ""))
    spans = orig_el.get("_spans") or []
    default_style = {
        "fontName": str(orig_el.get("fontName", "")),
        "fontSize": float(orig_el.get("fontSize", 10.0)),
        "bold": bool(orig_el.get("bold", False)),
        "italic": bool(orig_el.get("italic", False)),
        "color": str(orig_el.get("color", "#111111")),
    }

    # Build per-character style table for orig_text (plus exact inter-span CSS padding offsets on span start indices)
    n_orig = len(orig_text)
    char_styles: list[dict[str, Any]] = [default_style] * max(1, n_orig)
    char_pads: list[float] = [0.0] * max(1, n_orig)
    for sp in spans:
        st = {
            "fontName": str(sp.get("fontName", default_style["fontName"])),
            "fontSize": float(sp.get("fontSize", default_style["fontSize"])),
            "bold": bool(sp.get("bold", default_style["bold"])),
            "italic": bool(sp.get("italic", default_style["italic"])),
            "color": str(sp.get("color", default_style["color"])),
        }
        s0 = max(0, min(n_orig, int(sp["start"])))
        s1 = max(s0, min(n_orig, int(sp["end"])))
        if s0 < len(char_pads):
            char_pads[s0] = float(sp.get("padBefore", 0.0))
        for idx in range(s0, s1):
            char_styles[idx] = st

    # Check which properties the user explicitly changed in the Inspector
    op_size = float(op.get("fontSize", default_style["fontSize"]))
    orig_size = max(1.0, float(orig_el.get("fontSize", op_size)))
    size_scale = (op_size / orig_size) if abs(op_size - orig_size) >= 0.25 else 1.0
    user_color = str(op.get("color", default_style["color"]))
    override_color = user_color.lower() != str(orig_el.get("color", "")).lower()
    override_bold = bool(op.get("bold", default_style["bold"])) != bool(orig_el.get("bold", False))
    override_italic = bool(op.get("italic", default_style["italic"])) != bool(orig_el.get("italic", False))
    target_bold = bool(op.get("bold", False))
    target_italic = bool(op.get("italic", False))

    def _apply_overrides(st: dict[str, Any]) -> dict[str, Any]:
        out = dict(st)
        if abs(size_scale - 1.0) > 1e-3:
            out["fontSize"] = round(max(3.0, st["fontSize"] * size_scale), 2)
        if override_color:
            out["color"] = user_color
        if override_bold:
            out["bold"] = target_bold
        if override_italic:
            out["italic"] = target_italic
        return out

    # Diff orig_text -> new_text to preserve every unchanged span's formatting and exact CSS inter-span padding!
    sm = difflib.SequenceMatcher(None, orig_text, new_text, autojunk=False)
    new_char_styles: list[dict[str, Any]] = []
    new_char_pads: list[float] = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            for k in range(i1, i2):
                idx = min(k, len(char_styles) - 1)
                new_char_styles.append(_apply_overrides(char_styles[idx]))
                new_char_pads.append(char_pads[idx])
        elif tag == "replace":
            rep_slice = char_styles[i1 : min(i2, len(char_styles))] or [default_style]
            base_st = _apply_overrides(rep_slice[0])
            lead_pad = char_pads[i1] if i1 < len(char_pads) else 0.0
            for offset_j in range(j2 - j1):
                new_char_styles.append(base_st)
                new_char_pads.append(lead_pad if offset_j == 0 else 0.0)
        elif tag == "insert":
            ref_idx = i1 - 1 if i1 > 0 else min(i1, len(char_styles) - 1)
            base_st = _apply_overrides(char_styles[max(0, ref_idx)])
            for _ in range(j2 - j1):
                new_char_styles.append(base_st)
                new_char_pads.append(0.0)

    # Collapse adjacent characters with identical styles into compact runs (splitting when padBefore > 0.25)
    runs: list[dict[str, Any]] = []
    for ch, st, pad in zip(new_text, new_char_styles, new_char_pads):
        if (
            runs
            and pad <= 0.25
            and runs[-1]["fontName"] == st["fontName"]
            and runs[-1]["fontSize"] == st["fontSize"]
            and runs[-1]["bold"] == st["bold"]
            and runs[-1]["italic"] == st["italic"]
            and runs[-1]["color"] == st["color"]
        ):
            runs[-1]["text"] += ch
        else:
            runs.append({**st, "text": ch, "padBefore": pad})
    return runs


def draw_rich_text(
    page: pymupdf.Page,
    origin: tuple[float, float],
    styled_runs: list[dict[str, Any]],
    embedded_fonts: list[tuple[str, pymupdf.Font]],
    align: str = "left",
    align_box: tuple[float, float] | None = None,
    wrap_width: float | None = None,
    line_height: float | None = None,
    underline: bool = False,
    script: str = "normal",
) -> None:
    """Render mixed-style text (bold/italic/mono/colors/sizes/underline/super/sub) with optional word-wrapping."""
    if not styled_runs:
        return
    pr = page.rect
    max_raw_fs = max(float(r["fontSize"]) for r in styled_runs)
    script_scale = 0.68 if script in ("super", "sub") else 1.0
    script_dy = -max_raw_fs * 0.36 if script == "super" else (max_raw_fs * 0.22 if script == "sub" else 0.0)
    base_ox, base_oy = float(origin[0]), float(origin[1]) + script_dy

    # Resolve font objects for a styled chunk (tuple: font, text, fontsize, color, pad_before)
    def _resolve_glyph_runs(run: dict[str, Any], text_piece: str, pad_before: float = 0.0) -> list[tuple[pymupdf.Font, str, float, str, float]]:
        fn = run["fontName"]
        fs = float(run["fontSize"]) * script_scale
        b = bool(run["bold"])
        it = bool(run["italic"])
        col = str(run["color"])
        emb = _select_embedded_candidates(embedded_fonts, fn, b, it)
        primary, fallback, mono = _choose_font_pair(b, it, _font_family(fn))
        split = _split_font_runs(text_piece, emb, primary, fallback, mono)
        return [(fobj, rt, fs, col, pad_before if idx == 0 else 0.0) for idx, (fobj, rt) in enumerate(split)]

    def _measure_piece(piece_runs: list[tuple[pymupdf.Font, str, float, str, float]]) -> float:
        return sum(pad + f.text_length(rt, fontsize=fs) for f, rt, fs, _, pad in piece_runs)

    # Split styled_runs on explicit '\\n' into hard lines
    hard_lines: list[list[dict[str, Any]]] = [[]]
    for run in styled_runs:
        parts = run["text"].replace("\\r\\n", "\\n").replace("\\r", "\\n").split("\\n")
        for idx, part in enumerate(parts):
            if idx > 0:
                hard_lines.append([])
            if part:
                hard_lines[-1].append({**run, "text": part, "padBefore": float(run.get("padBefore", 0.0)) if idx == 0 else 0.0})

    # Convert each hard line into visual lines (word-wrapping if wrap_width is set)
    visual_lines: list[list[tuple[pymupdf.Font, str, float, str, float]]] = []
    for hline in hard_lines:
        if not hline:
            visual_lines.append([])
            continue
        if wrap_width is None or wrap_width <= 20.0:
            glyphs: list[tuple[pymupdf.Font, str, float, str, float]] = []
            for r in hline:
                glyphs.extend(_resolve_glyph_runs(r, r["text"], float(r.get("padBefore", 0.0))))
            visual_lines.append(glyphs)
            continue

        # Tokenize into alternating non-space word tokens and space tokens, preserving styles inside mixed-style words
        tokens: list[tuple[bool, list[tuple[pymupdf.Font, str, float, str, float]], float]] = []
        cur_word: list[tuple[pymupdf.Font, str, float, str, float]] = []
        cur_is_space: bool | None = None

        def _flush_tok() -> None:
            nonlocal cur_word, cur_is_space
            if cur_word and cur_is_space is not None:
                tokens.append((cur_is_space, cur_word, _measure_piece(cur_word)))
            cur_word = []
            cur_is_space = None

        for r in hline:
            r_pad = float(r.get("padBefore", 0.0))
            for seg_idx, seg in enumerate(re.findall(r"\\s+|\\S+", r["text"])):
                is_sp = seg.isspace()
                if cur_is_space is not None and is_sp != cur_is_space:
                    _flush_tok()
                cur_is_space = is_sp
                cur_word.extend(_resolve_glyph_runs(r, seg, r_pad if seg_idx == 0 else 0.0))
        _flush_tok()

        cur_line: list[tuple[pymupdf.Font, str, float, str, float]] = []
        cur_w = 0.0
        max_w = wrap_width * 1.03
        for is_sp, seg_glyphs, seg_w in tokens:
            if not cur_line and is_sp:
                continue
            if cur_line and not is_sp and (cur_w + seg_w > max_w):
                # Trim trailing spaces on wrapped line
                while cur_line and cur_line[-1][1].isspace():
                    cur_line.pop()
                visual_lines.append(cur_line)
                # Drop leading CSS pad on newly wrapped line start
                first = seg_glyphs[0]
                cur_line = [(first[0], first[1], first[2], first[3], 0.0), *seg_glyphs[1:]]
                cur_w = _measure_piece(cur_line)
            else:
                cur_line.extend(seg_glyphs)
                cur_w += seg_w
        if cur_line:
            while cur_line and cur_line[-1][1].isspace():
                cur_line.pop()
            if cur_line:
                visual_lines.append(cur_line)

    max_fs = max(float(r["fontSize"]) for r in styled_runs)
    step_y = float(line_height) if (line_height and line_height > 2.0) else max_fs * 1.32

    # Group TextWriters by RGB color so multi-colored rich paragraphs render cleanly
    writers: dict[str, pymupdf.TextWriter] = {}
    underline_segs: list[tuple[float, float, float, float, str]] = []
    for line_idx, vline in enumerate(visual_lines):
        if not vline:
            continue
        line_w = _measure_piece(vline)
        ox = base_ox
        oy = base_oy + line_idx * step_y

        if align_box is not None and align in ("center", "right"):
            box_l, box_r = align_box
            if align == "center":
                ox = (box_l + box_r) * 0.5 - line_w * 0.5
            else:
                ox = box_r - line_w
        elif align_box is None and align in ("center", "right"):
            if align == "center":
                ox = base_ox - line_w * 0.5
            else:
                ox = base_ox - line_w

        max_x = max(pr.x0 + 1.0, pr.x1 - line_w - 1.0)
        ox = max(pr.x0 + 1.0, min(ox, max_x))
        oy = max(pr.y0 + max_fs * 0.85, min(oy, pr.y1 - 1.0))

        cur_pos = pymupdf.Point(ox, oy)
        for font_obj, run_text, fs, col_hex, pad_before in vline:
            if pad_before > 0.0:
                cur_pos = pymupdf.Point(cur_pos.x + pad_before, cur_pos.y)
            tw = writers.get(col_hex)
            if tw is None:
                tw = pymupdf.TextWriter(pr, color=hex_to_rgb_tuple(col_hex))
                writers[col_hex] = tw
            res = tw.append(cur_pos, run_text, font=font_obj, fontsize=fs)
            cur_pos = res[1]
        if underline and line_w > 0.5:
            line_fs = max(fs for _, _, fs, _, _ in vline)
            line_col = vline[0][3]
            underline_segs.append((ox, oy + line_fs * 0.14, line_w, line_fs, line_col))

    for col_hex, tw in writers.items():
        tw.write_text(page, color=hex_to_rgb_tuple(col_hex))
    for ux, uy, ulw, ufs, ucol in underline_segs:
        page.draw_line(
            pymupdf.Point(ux, uy),
            pymupdf.Point(ux + ulw, uy),
            color=hex_to_rgb_tuple(ucol),
            width=max(0.5, ufs * 0.075),
            overlay=True,
        )


def apply_operations_to_page(
    src_doc: pymupdf.Document,
    dst_doc: pymupdf.Document,
    src_page_index: int,
    operations: list[dict[str, Any]],
    dst_page_index: int | None = None,
    embedded_fonts: list[tuple[str, pymupdf.Font]] | None = None,
    orig_texts: list[dict[str, Any]] | None = None,
) -> None:
    """Apply graphic/region and text edits losslessly on dst_doc[dst_page_index], sourcing clips from untouched src_doc."""
    target_idx = src_page_index if dst_page_index is None else dst_page_index
    page = dst_doc[target_idx]

    region_deletes = [op for op in operations if op.get("kind") == "delete_region"]
    region_moves = [op for op in operations if op.get("kind") == "move_region"]
    text_deletes = [op for op in operations if op.get("kind") == "delete_text"]
    text_edits = [op for op in operations if op.get("kind") == "edit_text"]
    text_adds = [op for op in operations if op.get("kind") == "add_text"]
    shape_adds = [op for op in operations if op.get("kind") == "add_shape"]
    image_adds = [op for op in operations if op.get("kind") == "add_image"]

    # 1a. In-place shape/bar recolors (preserve any text inside the box via PDF_REDACT_TEXT_NONE + overlay=False!)
    in_place_recolors = [
        op
        for op in region_moves
        if op.get("recolorHex")
        and op.get("elementType") in ("bar", "shape")
        and abs(float(op.get("dx", 0.0))) < 0.1
        and abs(float(op.get("dy", 0.0))) < 0.1
        and abs(float(op.get("scale", 1.0)) - 1.0) < 0.01
    ]
    recolor_ids = {op["id"] for op in in_place_recolors}
    other_region_moves = [op for op in region_moves if op["id"] not in recolor_ids]

    if in_place_recolors:
        for op in in_place_recolors:
            b = op["bbox"]
            rect = pymupdf.Rect(b[0], b[1], b[2], b[3])
            fill = hex_to_rgb_tuple(op.get("bgColor", "#ffffff"))
            page.add_redact_annot(rect, fill=fill)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
            text=pymupdf.PDF_REDACT_TEXT_NONE,
        )
        for op in in_place_recolors:
            b = op["bbox"]
            inset = 1.0
            shape_rect = pymupdf.Rect(b[0] + inset, b[1] + inset, b[2] - inset, b[3] - inset)
            stroke = hex_to_rgb_tuple(op.get("strokeColor")) if op.get("strokeColor") else None
            page.draw_rect(
                shape_rect,
                color=stroke,
                fill=hex_to_rgb_tuple(op["recolorHex"]),
                width=0.6 if stroke else 0.0,
                overlay=False,
            )

    # 1b. Graphic/region deletions, moves, and scales
    if region_deletes or other_region_moves:
        for op in region_deletes + other_region_moves:
            b = op["bbox"]
            rect = pymupdf.Rect(b[0], b[1], b[2], b[3])
            fill = hex_to_rgb_tuple(op.get("bgColor", "#ffffff"))
            page.add_redact_annot(rect, fill=fill)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_PIXELS,
            graphics=pymupdf.PDF_REDACT_LINE_ART_REMOVE_IF_COVERED,
        )
        for op in other_region_moves:
            b = op["bbox"]
            dx = float(op.get("dx", 0.0))
            dy = float(op.get("dy", 0.0))
            sc = float(op.get("scale", 1.0))
            sc = max(0.25, min(3.0, sc))
            src_rect = pymupdf.Rect(b[0], b[1], b[2], b[3])
            cx = (b[0] + b[2]) * 0.5 + dx
            cy = (b[1] + b[3]) * 0.5 + dy
            half_w = src_rect.width * 0.5 * sc
            half_h = src_rect.height * 0.5 * sc
            dst_rect = pymupdf.Rect(cx - half_w, cy - half_h, cx + half_w, cy + half_h)

            recolor = op.get("recolorHex")
            if recolor and op.get("elementType") in ("bar", "shape"):
                inset = 1.0
                shape_rect = pymupdf.Rect(
                    dst_rect.x0 + inset,
                    dst_rect.y0 + inset,
                    dst_rect.x1 - inset,
                    dst_rect.y1 - inset,
                )
                stroke = hex_to_rgb_tuple(op.get("strokeColor")) if op.get("strokeColor") else None
                page.draw_rect(
                    shape_rect,
                    color=stroke,
                    fill=hex_to_rgb_tuple(recolor),
                    width=0.6 if stroke else 0.0,
                )
            else:
                page.show_pdf_page(dst_rect, src_doc, src_page_index, clip=src_rect)

    # 2. Text deletions and edits (redact ONLY text with fill=False so backgrounds, code pills, banners & plot lines stay 100% intact!)
    if text_deletes or text_edits:
        for op in text_deletes + text_edits:
            b = op["bbox"]
            rect = pymupdf.Rect(b[0] - 0.3, b[1] - 0.3, b[2] + 0.3, b[3] + 0.3)
            page.add_redact_annot(rect, fill=False)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
        )

    # 3. Draw edited text & newly added text using exact embedded PDF fonts & rich per-span formatting!
    if embedded_fonts is None:
        embedded_fonts = extract_page_embedded_fonts(src_doc, src_page_index) if (text_edits or text_adds) else []
    if orig_texts is None and text_edits:
        orig_texts = extract_text_elements(src_doc[src_page_index], None, 1.0)

    for op in text_edits:
        new_text = str(op.get("newText", ""))
        if not new_text:
            continue
        dx = float(op.get("dx", 0.0))
        dy = float(op.get("dy", 0.0))
        fontsize = float(op.get("fontSize", 8.0))
        bold = bool(op.get("bold", False))
        italic = bool(op.get("italic", False))
        underline = bool(op.get("underline", False))
        script = str(op.get("script", "normal") or "normal")
        angle = float(op.get("angle", 0.0))
        align = str(op.get("align", "left"))
        font_name = op.get("fontName")
        origin = op.get("origin")
        b = op["bbox"]

        if origin and len(origin) == 2:
            base_x, base_y = float(origin[0]), float(origin[1])
        else:
            base_x, base_y = float(b[0]), float(b[3]) - fontsize * 0.2

        ox = base_x + dx
        oy = base_y + dy
        align_box = (float(b[0]) + dx, float(b[2]) + dx) if abs(angle) < 1.0 else None

        orig_el = _find_matching_orig_text(orig_texts or [], op) if abs(angle) < 1.0 else None
        orig_spans = orig_el.get("_spans", []) if orig_el else []
        has_rich_or_para = bool(orig_el and (orig_el.get("_isParagraph") or len(orig_spans) > 1))

        if has_rich_or_para and orig_el is not None:
            styled_runs = _build_styled_runs_for_edit(orig_el, new_text, op)
            wrap_w = float(orig_el.get("_lineWidth", b[2] - b[0])) if orig_el.get("_isParagraph") else None
            lh = float(orig_el.get("_lineHeight", fontsize * 1.32))
            draw_rich_text(
                page,
                origin=(ox, oy),
                styled_runs=styled_runs,
                embedded_fonts=embedded_fonts,
                align=align,
                align_box=align_box,
                wrap_width=wrap_w,
                line_height=lh,
                underline=underline,
                script=script,
            )
        else:
            emb_candidates = _select_embedded_candidates(embedded_fonts, font_name, bold, italic)
            draw_unicode_text(
                page,
                origin=(ox, oy),
                text=new_text,
                fontsize=fontsize,
                bold=bold,
                italic=italic,
                color_hex=str(op.get("color", "#111111")),
                angle=angle,
                embedded_candidates=emb_candidates,
                align=align,
                align_box=align_box,
                font_name=font_name,
                underline=underline,
                script=script,
            )

    for op in text_adds:
        txt = str(op.get("text", ""))
        if not txt:
            continue
        fontsize = float(op.get("fontSize", 10.0))
        bold = bool(op.get("bold", False))
        italic = bool(op.get("italic", False))
        underline = bool(op.get("underline", False))
        script = str(op.get("script", "normal") or "normal")
        align = str(op.get("align", "left"))
        x = float(op.get("x", 40.0))
        y = float(op.get("y", 40.0))
        emb_candidates = _select_embedded_candidates(embedded_fonts, None, bold, italic)
        draw_unicode_text(
            page,
            origin=(x, y),
            text=txt,
            fontsize=fontsize,
            bold=bold,
            italic=italic,
            color_hex=str(op.get("color", "#111111")),
            angle=float(op.get("angle", 0.0)),
            embedded_candidates=emb_candidates,
            align=align,
            align_box=None,
            underline=underline,
            script=script,
        )

    # 4. Newly inserted vector primitives (arrows, boxes, lines)
    for op in shape_adds:
        stype = str(op.get("shapeType", "rect"))
        x0 = float(op.get("x0", 0.0))
        y0 = float(op.get("y0", 0.0))
        x1 = float(op.get("x1", 20.0))
        y1 = float(op.get("y1", 20.0))
        stroke = hex_to_rgb_tuple(op.get("strokeColor", "#2563eb"))
        fill_hex = op.get("fillColor")
        fill = hex_to_rgb_tuple(fill_hex) if fill_hex else None
        width = max(0.5, min(12.0, float(op.get("strokeWidth", 1.5))))

        if stype == "rect":
            r = pymupdf.Rect(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
            if r.width >= 1.0 and r.height >= 1.0:
                page.draw_rect(r, color=stroke, fill=fill, width=width, overlay=True)
        elif stype == "line":
            page.draw_line(pymupdf.Point(x0, y0), pymupdf.Point(x1, y1), color=stroke, width=width, overlay=True)
        elif stype == "arrow":
            dx = x1 - x0
            dy = y1 - y0
            length = math.hypot(dx, dy)
            if length >= 2.0:
                ux, uy = dx / length, dy / length
                head_len = min(length * 0.45, max(7.0, width * 4.5))
                head_half_w = head_len * 0.42
                shaft_end = pymupdf.Point(x1 - ux * head_len * 0.7, y1 - uy * head_len * 0.7)
                page.draw_line(pymupdf.Point(x0, y0), shaft_end, color=stroke, width=width, overlay=True)
                px, py = -uy, ux
                tip = pymupdf.Point(x1, y1)
                left_pt = pymupdf.Point(x1 - ux * head_len + px * head_half_w, y1 - uy * head_len + py * head_half_w)
                right_pt = pymupdf.Point(x1 - ux * head_len - px * head_half_w, y1 - uy * head_len - py * head_half_w)
                page.draw_polyline([tip, left_pt, right_pt, tip], color=stroke, fill=stroke, width=0.5, closePath=True, overlay=True)

    # 5. Newly inserted workspace images (PNG/JPG/WEBP raster or crisp vector SVG)
    for op in image_adds:
        img_abs = op.get("absImagePath")
        if not img_abs or not os.path.exists(str(img_abs)):
            continue
        x = float(op.get("x", 20.0))
        y = float(op.get("y", 20.0))
        w = max(8.0, float(op.get("width", 100.0)))
        h = max(8.0, float(op.get("height", 80.0)))
        rect = pymupdf.Rect(x, y, x + w, y + h)
        if str(img_abs).lower().endswith(".svg"):
            svg_raw = pymupdf.open(str(img_abs))
            try:
                svg_pdf_bytes = svg_raw.convert_to_pdf()
            finally:
                svg_raw.close()
            svg_doc = pymupdf.open("pdf", svg_pdf_bytes)
            try:
                page.show_pdf_page(rect, svg_doc, 0, overlay=True)
            finally:
                svg_doc.close()
        else:
            page.insert_image(rect, filename=str(img_abs), keep_proportion=True, overlay=True)


def handle_inspect(req: dict[str, Any]) -> dict[str, Any]:
    file_path = req["filePath"]
    page_index = int(req.get("pageIndex", 0))
    dpi = int(req.get("dpi", 150))

    doc, doc_key = get_cached_pdf(file_path)
    page_count = len(doc)
    page_index = max(0, min(page_index, page_count - 1))
    page = doc[page_index]
    pr = page.rect
    b64, px_w, px_h, scale, pix = render_page_png_base64(page, dpi=dpi)
    texts = get_cached_text_elements(doc, doc_key, page_index, pix, scale)
    pub_texts = _public_text_elements(texts)
    regions = extract_graphic_elements(page, pub_texts, pix, scale)
    # Warm embedded font cache in background of inspect so the very first edit preview is instant!
    get_cached_embedded_fonts(doc, doc_key, page_index)
    return {
        "pageCount": page_count,
        "pageIndex": page_index,
        "widthPt": round(pr.width, 2),
        "heightPt": round(pr.height, 2),
        "imageWidth": px_w,
        "imageHeight": px_h,
        "imageDataUri": f"data:image/png;base64,{b64}",
        "texts": pub_texts,
        "regions": regions,
    }


def draw_comment_pins(page: pymupdf.Page, operations: list[dict[str, Any]]) -> None:
    """Draw numbered amber callout pins on preview PNGs sent to agents (NEVER drawn into saved PDFs!)."""
    comments = [op for op in operations if op.get("kind") == "comment"]
    if not comments:
        return
    pr = page.rect
    amber_fill = (0.96, 0.62, 0.04)  # #f59e0b
    amber_stroke = (0.71, 0.33, 0.04)  # #b45309
    white = (1.0, 1.0, 1.0)
    pin_r = max(6.5, min(10.0, min(pr.width, pr.height) * 0.022))

    for idx, op in enumerate(comments, start=1):
        b = op.get("bbox")
        if b and len(b) == 4:
            box = pymupdf.Rect(float(b[0]), float(b[1]), float(b[2]), float(b[3]))
            page.draw_rect(box, color=amber_fill, fill=amber_fill, fill_opacity=0.12, width=1.4, dashes="[3 2] 0", overlay=True)

        cx = max(pr.x0 + pin_r + 1.0, min(float(op.get("x", 40.0)), pr.x1 - pin_r - 1.0))
        cy = max(pr.y0 + pin_r + 1.0, min(float(op.get("y", 40.0)), pr.y1 - pin_r - 1.0))
        center = pymupdf.Point(cx, cy)
        page.draw_circle(center, pin_r, color=white, fill=amber_fill, width=1.2, overlay=True)
        page.draw_circle(center, pin_r, color=amber_stroke, width=0.6, overlay=True)

        label = str(idx)
        fs = pin_r * 1.15
        tw = pymupdf.get_text_length(label, fontname="hebo", fontsize=fs)
        page.insert_text(
            pymupdf.Point(cx - tw * 0.5, cy + fs * 0.35),
            label,
            fontname="hebo",
            fontsize=fs,
            color=white,
            overlay=True,
        )


def handle_preview(req: dict[str, Any]) -> dict[str, Any]:
    file_path = req["filePath"]
    page_index = int(req.get("pageIndex", 0))
    dpi = int(req.get("dpi", 150))
    operations = req.get("operations", [])
    show_comment_pins = bool(req.get("showCommentPins", False))

    src_doc, doc_key = get_cached_pdf(file_path)
    page_index = max(0, min(page_index, len(src_doc) - 1))

    non_comment_ops = [op for op in operations if op.get("kind") != "comment"]
    has_pins = show_comment_pins and any(op.get("kind") == "comment" for op in operations)

    # Fast path: no visual PDF modifications and no pins to burn into PNG -> render source page directly!
    if not non_comment_ops and not has_pins:
        b64, px_w, px_h, _, _ = render_page_png_base64(src_doc[page_index], dpi=dpi)
        return {
            "imageWidth": px_w,
            "imageHeight": px_h,
            "imageDataUri": f"data:image/png;base64,{b64}",
            "imageBase64": b64,
        }

    # Copy ONLY the single target page (huge speedup on multi-page PDFs!)
    dst_doc = pymupdf.open()
    try:
        dst_doc.insert_pdf(src_doc, from_page=page_index, to_page=page_index)
        if non_comment_ops:
            emb_fonts = get_cached_embedded_fonts(src_doc, doc_key, page_index)
            orig_texts = get_cached_text_elements(src_doc, doc_key, page_index)
            apply_operations_to_page(
                src_doc,
                dst_doc,
                src_page_index=page_index,
                operations=non_comment_ops,
                dst_page_index=0,
                embedded_fonts=emb_fonts,
                orig_texts=orig_texts,
            )
        if has_pins:
            draw_comment_pins(dst_doc[0], operations)
        b64, px_w, px_h, _, _ = render_page_png_base64(dst_doc[0], dpi=dpi)
        return {
            "imageWidth": px_w,
            "imageHeight": px_h,
            "imageDataUri": f"data:image/png;base64,{b64}",
            "imageBase64": b64,
        }
    finally:
        dst_doc.close()


def handle_save(req: dict[str, Any]) -> dict[str, Any]:
    file_path = req["filePath"]
    output_path = req["outputPath"]
    backup_path = req.get("backupPath")
    refresh_backup = bool(req.get("refreshBackup", False))
    page_index = int(req.get("pageIndex", 0))
    operations = req.get("operations", [])
    # Multi-page support: accept optional map of { pageIndexStr: operations[] } so saving page 2 preserves page 1!
    pages_ops = req.get("pagesOperations")

    created_backup = False
    if backup_path and os.path.abspath(file_path) == os.path.abspath(output_path):
        if refresh_backup or not os.path.exists(backup_path):
            shutil.copy2(file_path, backup_path)
            created_backup = True
            _invalidate_cache_for(backup_path)

    src_doc, doc_key = get_cached_pdf(file_path)
    dst_doc = pymupdf.open()
    tmp_out = f"{output_path}.figedit.{os.getpid()}.tmp"
    try:
        dst_doc.insert_pdf(src_doc)
        # Preserve document bookmarks (TOC) and metadata across saves!
        try:
            toc = src_doc.get_toc(simple=False)
            if toc:
                dst_doc.set_toc(toc)
        except Exception:
            pass
        try:
            if src_doc.metadata:
                dst_doc.set_metadata(src_doc.metadata)
        except Exception:
            pass
        total_pages = len(dst_doc)
        if isinstance(pages_ops, dict) and pages_ops:
            for k, ops in pages_ops.items():
                try:
                    pidx = int(k)
                except ValueError:
                    continue
                if 0 <= pidx < total_pages and isinstance(ops, list) and ops:
                    emb_fonts = get_cached_embedded_fonts(src_doc, doc_key, pidx)
                    orig_texts = get_cached_text_elements(src_doc, doc_key, pidx)
                    apply_operations_to_page(
                        src_doc,
                        dst_doc,
                        src_page_index=pidx,
                        operations=ops,
                        dst_page_index=pidx,
                        embedded_fonts=emb_fonts,
                        orig_texts=orig_texts,
                    )
        else:
            pidx = max(0, min(page_index, total_pages - 1))
            emb_fonts = get_cached_embedded_fonts(src_doc, doc_key, pidx)
            orig_texts = get_cached_text_elements(src_doc, doc_key, pidx)
            apply_operations_to_page(
                src_doc,
                dst_doc,
                src_page_index=pidx,
                operations=operations,
                dst_page_index=pidx,
                embedded_fonts=emb_fonts,
                orig_texts=orig_texts,
            )
        dst_doc.save(tmp_out, garbage=3, deflate=True)
    except Exception:
        try:
            if os.path.exists(tmp_out):
                os.unlink(tmp_out)
        except Exception:
            pass
        raise
    finally:
        dst_doc.close()

    # Evict cached handle to output_path BEFORE os.replace (critical on Windows where open files cannot be replaced!)
    _invalidate_cache_for(output_path)
    os.replace(tmp_out, output_path)
    return {
        "savedPath": output_path,
        "backupPath": backup_path if created_backup or (backup_path and os.path.exists(backup_path)) else None,
        "createdBackup": created_backup,
    }


def handle_thumbnails(req: dict[str, Any]) -> dict[str, Any]:
    file_path = req["filePath"]
    max_pages = max(1, min(60, int(req.get("maxPages", 40))))
    doc, _ = get_cached_pdf(file_path)
    total = len(doc)
    thumbs: list[dict[str, Any]] = []
    for idx in range(min(total, max_pages)):
        page = doc[idx]
        pr = page.rect
        max_dim = max(1.0, pr.width, pr.height)
        scale = min(140.0 / max_dim, 0.75)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
        jpg = pix.tobytes("jpeg", jpg_quality=76)
        b64 = base64.b64encode(jpg).decode("ascii")
        thumbs.append(
            {
                "pageIndex": idx,
                "widthPt": round(pr.width, 2),
                "heightPt": round(pr.height, 2),
                "rotation": int(page.rotation),
                "imageDataUri": f"data:image/jpeg;base64,{b64}",
            }
        )
    return {"pageCount": total, "thumbnails": thumbs}


def handle_page_op(req: dict[str, Any]) -> dict[str, Any]:
    file_path = req["filePath"]
    output_path = req.get("outputPath") or file_path
    backup_path = req.get("backupPath")
    page_index = int(req.get("pageIndex", 0))
    action = str(req.get("action", ""))

    created_backup = False
    if backup_path and os.path.abspath(file_path) == os.path.abspath(output_path):
        if not os.path.exists(backup_path):
            shutil.copy2(file_path, backup_path)
            created_backup = True
            _invalidate_cache_for(backup_path)

    src_doc, _ = get_cached_pdf(file_path)
    dst_doc = pymupdf.open()
    tmp_out = f"{output_path}.figedit.{os.getpid()}.tmp"
    new_idx = page_index
    try:
        dst_doc.insert_pdf(src_doc)
        try:
            if src_doc.metadata:
                dst_doc.set_metadata(src_doc.metadata)
        except Exception:
            pass
        total = len(dst_doc)
        if total == 0:
            raise ValueError("Document has no pages")
        pidx = max(0, min(page_index, total - 1))

        if action == "rotate_cw":
            pg = dst_doc[pidx]
            pg.set_rotation((pg.rotation + 90) % 360)
            new_idx = pidx
        elif action == "rotate_ccw":
            pg = dst_doc[pidx]
            pg.set_rotation((pg.rotation - 90) % 360)
            new_idx = pidx
        elif action == "duplicate":
            dst_doc.fullcopy_page(pidx, pidx + 1)
            new_idx = pidx + 1
        elif action == "insert_blank":
            pr = dst_doc[pidx].rect
            dst_doc.new_page(pno=pidx + 1, width=pr.width, height=pr.height)
            new_idx = pidx + 1
        elif action == "delete":
            if total <= 1:
                raise ValueError("Cannot delete the only page of a PDF")
            dst_doc.delete_page(pidx)
            new_idx = max(0, min(pidx, len(dst_doc) - 1))
        elif action == "move_up":
            if pidx > 0:
                dst_doc.move_page(pidx, pidx - 1)
                new_idx = pidx - 1
            else:
                new_idx = 0
        elif action == "move_down":
            if pidx < total - 1:
                dst_doc.move_page(pidx, pidx + 2 if pidx + 2 < total else -1)
                new_idx = pidx + 1
            else:
                new_idx = total - 1
        else:
            raise ValueError(f"Unknown page action: {action}")

        new_count = len(dst_doc)
        dst_doc.save(tmp_out, garbage=3, deflate=True)
    except Exception:
        try:
            if os.path.exists(tmp_out):
                os.unlink(tmp_out)
        except Exception:
            pass
        raise
    finally:
        dst_doc.close()

    _invalidate_cache_for(output_path)
    os.replace(tmp_out, output_path)
    return {
        "pageCount": new_count,
        "newPageIndex": new_idx,
        "createdBackup": created_backup,
    }


def main() -> None:
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            msg = json.loads(line)
            req_id = msg.get("id")
            cmd = msg.get("cmd")
            payload = msg.get("payload", {})
            if cmd == "ping":
                result = {"pong": True, "pymupdf": pymupdf.__version__}
            elif cmd == "inspect":
                result = handle_inspect(payload)
            elif cmd == "preview":
                result = handle_preview(payload)
            elif cmd == "save":
                result = handle_save(payload)
            elif cmd == "thumbnails":
                result = handle_thumbnails(payload)
            elif cmd == "page_op":
                result = handle_page_op(payload)
            else:
                raise ValueError(f"Unknown command: {cmd}")
            resp = {"id": req_id, "ok": True, "result": result}
        except Exception as exc:
            resp = {
                "id": req_id,
                "ok": False,
                "error": str(exc),
                "trace": traceback.format_exc(),
            }
        sys.stdout.write(json.dumps(resp) + "\\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
`;
