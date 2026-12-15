#!/usr/bin/env python3
"""Persistent JSON-lines PDF/SVG inspection and lossless vector patching worker for Paseo Figure Editor."""

from __future__ import annotations

import base64
from collections import OrderedDict
from functools import lru_cache
import json
import math
import os
import shutil
import sys
import traceback
from pathlib import Path
from typing import Any

import pymupdf

_MAX_CACHED_DOCS = 4
_MAX_CACHED_FONT_PAGES = 12
_DOC_CACHE: OrderedDict[tuple[str, int, int], pymupdf.Document] = OrderedDict()
_FONT_CACHE: OrderedDict[tuple[str, int, int, int], list[tuple[str, pymupdf.Font]]] = OrderedDict()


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


def open_as_pdf(file_path: str) -> pymupdf.Document:
    p = Path(file_path)
    ext = p.suffix.lower()
    if ext == ".svg":
        raw_doc = pymupdf.open(file_path)
        pdf_bytes = raw_doc.convert_to_pdf()
        raw_doc.close()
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


def extract_text_elements(page: pymupdf.Page, pix: pymupdf.Pixmap, scale: float) -> list[dict[str, Any]]:
    raw_dict = page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)
    pr = page.rect
    items: list[dict[str, Any]] = []

    for block in raw_dict.get("blocks", []):
        if block.get("type") != 0:
            continue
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
                same_size = abs(prev["size"] - s["size"]) <= max(0.8, prev["size"] * 0.15)
                gap = cur_box[0] - prev_box[2]
                max_gap = max(prev["size"] * 1.1, 5.0)
                vert_overlap = min(prev_box[3], cur_box[3]) - max(prev_box[1], cur_box[1]) > 0
                if same_size and vert_overlap and -2.0 <= gap <= max_gap:
                    groups[-1].append(s)
                else:
                    groups.append([s])

            angle = line_angle_deg(line.get("dir", (1.0, 0.0)))
            for grp in groups:
                parts: list[str] = []
                for idx, sp in enumerate(grp):
                    txt = sp["text"]
                    if idx > 0:
                        prev_sp = grp[idx - 1]
                        gap = sp["bbox"][0] - prev_sp["bbox"][2]
                        if gap > prev_sp["size"] * 0.18 and not parts[-1].endswith(" ") and not txt.startswith(" "):
                            parts.append(" ")
                    parts.append(txt)
                full_text = "".join(parts).strip()
                if not full_text:
                    continue

                x0 = min(sp["bbox"][0] for sp in grp)
                y0 = min(sp["bbox"][1] for sp in grp)
                x1 = max(sp["bbox"][2] for sp in grp)
                y1 = max(sp["bbox"][3] for sp in grp)
                primary = max(grp, key=lambda sp: len(sp["text"].strip()))
                origin = primary.get("origin", [x0, y1])
                bbox = [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]
                rect = pymupdf.Rect(x0, y0, x1, y1)
                bg = sample_bg_color(page, rect, pix, scale)
                items.append(
                    {
                        "text": full_text,
                        "bbox": bbox,
                        "origin": [round(float(origin[0]), 2), round(float(origin[1]), 2)],
                        "fontSize": round(float(primary["size"]), 2),
                        "fontName": str(primary.get("font", "")),
                        "bold": is_bold_font(str(primary.get("font", "")), int(primary.get("flags", 0))),
                        "italic": is_italic_font(str(primary.get("font", "")), int(primary.get("flags", 0))),
                        "color": rgb_int_to_hex(int(primary.get("color", 0))),
                        "angle": angle,
                        "bgColor": bg,
                    }
                )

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


def _select_embedded_candidates(
    embedded_fonts: list[tuple[str, pymupdf.Font]],
    font_name: str | None,
    bold: bool,
    italic: bool,
) -> list[pymupdf.Font]:
    """Order extracted embedded PDF fonts by how closely they match the target font name & bold/italic style."""
    if not embedded_fonts:
        return []
    target_clean = _strip_subset_prefix(font_name or "").lower()
    target_base = target_clean.split("-")[0] if target_clean else ""

    scored: list[tuple[int, pymupdf.Font]] = []
    for name, fobj in embedded_fonts:
        low = name.lower()
        f_bold = any(k in low for k in ("bold", "black", "heavy", "semibold", "demi"))
        f_ital = any(k in low for k in ("italic", "oblique", "slant"))
        score = 0
        if target_clean and low == target_clean and f_bold == bold and f_ital == italic:
            score += 100
        elif target_base and low.startswith(target_base):
            score += 40
        if f_bold == bold:
            score += 30
        if f_ital == italic:
            score += 30
        if f_bold == bold and f_ital == italic:
            scored.append((score, fobj))

    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [fobj for _, fobj in scored]


@lru_cache(maxsize=8)
def _choose_font_pair(bold: bool, italic: bool) -> tuple[pymupdf.Font, pymupdf.Font, pymupdf.Font]:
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
) -> None:
    if not text:
        return
    primary, fallback, mono = _choose_font_pair(bold, italic)
    rgb = hex_to_rgb_tuple(color_hex)
    pr = page.rect
    base_ox, base_oy = float(origin[0]), float(origin[1])
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    line_height = fontsize * 1.25

    tw = pymupdf.TextWriter(pr, color=rgb)
    anchor_pos = pymupdf.Point(base_ox, base_oy)

    for line_idx, line_text in enumerate(lines):
        if not line_text:
            continue
        runs = _split_font_runs(line_text, embedded_candidates or [], primary, fallback, mono)
        line_w = sum(f.text_length(rt, fontsize=fontsize) for f, rt in runs)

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
            oy = max(pr.y0 + fontsize * 0.85, min(oy, pr.y1 - 1.0))

        cur_pos = pymupdf.Point(ox, oy)
        for font_obj, run_text in runs:
            res = tw.append(cur_pos, run_text, font=font_obj, fontsize=fontsize)
            cur_pos = res[1]

    if abs(angle) > 0.5:
        morph = (anchor_pos, pymupdf.Matrix(angle))
        tw.write_text(page, color=rgb, morph=morph)
    else:
        tw.write_text(page, color=rgb)


def apply_operations_to_page(
    src_doc: pymupdf.Document,
    dst_doc: pymupdf.Document,
    src_page_index: int,
    operations: list[dict[str, Any]],
    dst_page_index: int | None = None,
    embedded_fonts: list[tuple[str, pymupdf.Font]] | None = None,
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

    # 2. Text deletions and edits (redact ONLY text, preserving ALL underlying plot lines & images!)
    if text_deletes or text_edits:
        for op in text_deletes + text_edits:
            b = op["bbox"]
            rect = pymupdf.Rect(b[0] - 0.3, b[1] - 0.3, b[2] + 0.3, b[3] + 0.3)
            fill = hex_to_rgb_tuple(op.get("bgColor", "#ffffff"))
            page.add_redact_annot(rect, fill=fill)
        page.apply_redactions(
            images=pymupdf.PDF_REDACT_IMAGE_NONE,
            graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
        )

    # 3. Draw edited text & newly added text using exact embedded PDF fonts first (preserves original appearance!)
    if embedded_fonts is None:
        embedded_fonts = extract_page_embedded_fonts(src_doc, src_page_index) if (text_edits or text_adds) else []

    for op in text_edits:
        new_text = str(op.get("newText", ""))
        if not new_text:
            continue
        dx = float(op.get("dx", 0.0))
        dy = float(op.get("dy", 0.0))
        fontsize = float(op.get("fontSize", 8.0))
        bold = bool(op.get("bold", False))
        italic = bool(op.get("italic", False))
        angle = float(op.get("angle", 0.0))
        align = str(op.get("align", "left"))
        font_name = op.get("fontName")
        origin = op.get("origin")
        b = op["bbox"]
        emb_candidates = _select_embedded_candidates(embedded_fonts, font_name, bold, italic)

        if origin and len(origin) == 2:
            base_x, base_y = float(origin[0]), float(origin[1])
        else:
            base_x, base_y = float(b[0]), float(b[3]) - fontsize * 0.2

        ox = base_x + dx
        oy = base_y + dy
        align_box = (float(b[0]) + dx, float(b[2]) + dx) if abs(angle) < 1.0 else None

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
        )

    for op in text_adds:
        txt = str(op.get("text", ""))
        if not txt:
            continue
        fontsize = float(op.get("fontSize", 10.0))
        bold = bool(op.get("bold", False))
        italic = bool(op.get("italic", False))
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
    texts = extract_text_elements(page, pix, scale)
    regions = extract_graphic_elements(page, texts, pix, scale)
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
        "texts": texts,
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
            apply_operations_to_page(
                src_doc,
                dst_doc,
                src_page_index=page_index,
                operations=non_comment_ops,
                dst_page_index=0,
                embedded_fonts=emb_fonts,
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
                    apply_operations_to_page(
                        src_doc,
                        dst_doc,
                        src_page_index=pidx,
                        operations=ops,
                        dst_page_index=pidx,
                        embedded_fonts=emb_fonts,
                    )
        else:
            pidx = max(0, min(page_index, total_pages - 1))
            emb_fonts = get_cached_embedded_fonts(src_doc, doc_key, pidx)
            apply_operations_to_page(
                src_doc,
                dst_doc,
                src_page_index=pidx,
                operations=operations,
                dst_page_index=pidx,
                embedded_fonts=emb_fonts,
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
        sys.stdout.write(json.dumps(resp) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
