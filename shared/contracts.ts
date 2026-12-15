import { defineRpc, PluginAttachmentSearchPayloadSchema } from "@getpaseo/plugin";
import { z } from "zod";

export const bboxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);

export const textAlignSchema = z.enum(["left", "center", "right"]);
export type TextAlign = z.infer<typeof textAlignSchema>;

export const textScriptSchema = z.enum(["normal", "super", "sub"]);
export type TextScript = z.infer<typeof textScriptSchema>;

export const graphicElementTypeSchema = z.enum([
  "legend",
  "bar",
  "shape",
  "bracket",
  "error_bar",
  "curve",
  "axis",
  "image",
  "region",
]);
export type GraphicElementType = z.infer<typeof graphicElementTypeSchema>;

export const textElementSchema = z.object({
  id: z.string(),
  text: z.string(),
  bbox: bboxSchema,
  origin: z.tuple([z.number(), z.number()]),
  fontSize: z.number(),
  fontName: z.string(),
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean().optional(),
  script: textScriptSchema.optional(),
  color: z.string(),
  angle: z.number(),
  bgColor: z.string(),
  role: z.enum(["heading", "panel_label", "axis_label", "legend", "text"]),
});

export const regionCandidateSchema = z.object({
  id: z.string(),
  elementType: graphicElementTypeSchema.default("region"),
  label: z.string(),
  bbox: bboxSchema,
  bgColor: z.string(),
  fillColor: z.string().nullable().optional(),
  strokeColor: z.string().nullable().optional(),
  points: z.array(z.tuple([z.number(), z.number()])).optional(),
  containedTexts: z.array(z.string()),
});

export const deleteTextOpSchema = z.object({
  kind: z.literal("delete_text"),
  id: z.string(),
  text: z.string(),
  bbox: bboxSchema,
  bgColor: z.string(),
});

export const editTextOpSchema = z.object({
  kind: z.literal("edit_text"),
  id: z.string(),
  originalText: z.string(),
  newText: z.string(),
  bbox: bboxSchema,
  origin: z.tuple([z.number(), z.number()]),
  dx: z.number(),
  dy: z.number(),
  fontSize: z.number(),
  originalFontSize: z.number().optional(),
  fontName: z.string().optional(),
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean().optional(),
  script: textScriptSchema.optional(),
  color: z.string(),
  angle: z.number(),
  align: textAlignSchema.optional(),
  bgColor: z.string(),
});

export const addTextOpSchema = z.object({
  kind: z.literal("add_text"),
  id: z.string(),
  text: z.string(),
  x: z.number(),
  y: z.number(),
  fontSize: z.number(),
  bold: z.boolean(),
  italic: z.boolean(),
  underline: z.boolean().optional(),
  script: textScriptSchema.optional(),
  color: z.string(),
  angle: z.number(),
  align: textAlignSchema.optional(),
});

export const moveRegionOpSchema = z.object({
  kind: z.literal("move_region"),
  id: z.string(),
  elementType: graphicElementTypeSchema.optional(),
  label: z.string(),
  bbox: bboxSchema,
  dx: z.number(),
  dy: z.number(),
  scale: z.number().optional(),
  recolorHex: z.string().nullable().optional(),
  originalFillColor: z.string().nullable().optional(),
  strokeColor: z.string().nullable().optional(),
  bgColor: z.string(),
  containedTexts: z.array(z.string()),
});

export const deleteRegionOpSchema = z.object({
  kind: z.literal("delete_region"),
  id: z.string(),
  elementType: graphicElementTypeSchema.optional(),
  label: z.string(),
  bbox: bboxSchema,
  bgColor: z.string(),
  containedTexts: z.array(z.string()),
});

export const commentOpSchema = z.object({
  kind: z.literal("comment"),
  id: z.string(),
  text: z.string(),
  x: z.number(),
  y: z.number(),
  bbox: bboxSchema.optional(),
  targetLabel: z.string().optional(),
});

export const addShapeOpSchema = z.object({
  kind: z.literal("add_shape"),
  id: z.string(),
  shapeType: z.enum(["arrow", "rect", "line"]),
  x0: z.number(),
  y0: z.number(),
  x1: z.number(),
  y1: z.number(),
  strokeColor: z.string(),
  fillColor: z.string().nullable().optional(),
  strokeWidth: z.number().default(1.5),
});

export const addImageOpSchema = z.object({
  kind: z.literal("add_image"),
  id: z.string(),
  imagePath: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export const editOperationSchema = z.discriminatedUnion("kind", [
  deleteTextOpSchema,
  editTextOpSchema,
  addTextOpSchema,
  moveRegionOpSchema,
  deleteRegionOpSchema,
  commentOpSchema,
  addShapeOpSchema,
  addImageOpSchema,
]);

export type BBox = z.infer<typeof bboxSchema>;
export type TextElement = z.infer<typeof textElementSchema>;
export type RegionCandidate = z.infer<typeof regionCandidateSchema>;
export type EditOperation = z.infer<typeof editOperationSchema>;

export const figureEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  folder: z.string(),
  ext: z.enum(["pdf", "svg", "html", "md", "tex"]),
  sizeBytes: z.number(),
  mtimeMs: z.number(),
  hasEdits: z.boolean(),
  hasBackup: z.boolean(),
});

export type FigureEntry = z.infer<typeof figureEntrySchema>;

export const sourceMatchSchema = z.object({
  path: z.string(),
  score: z.number(),
  reasons: z.array(z.string()),
  sampleLines: z.array(z.object({ line: z.number(), text: z.string() })),
});

export type SourceMatch = z.infer<typeof sourceMatchSchema>;

export const listFiguresRpc = defineRpc({
  name: "fig.list",
  input: z.object({
    workspaceId: z.string(),
    query: z.string().optional(),
  }),
  output: z.object({
    figures: z.array(figureEntrySchema),
    total: z.number(),
  }),
});

export const inspectFigureRpc = defineRpc({
  name: "fig.inspect",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    pageIndex: z.number().int().min(0).default(0),
    dpi: z.number().int().min(72).max(600).default(220),
  }),
  output: z.object({
    path: z.string(),
    pageCount: z.number(),
    pageIndex: z.number(),
    widthPt: z.number(),
    heightPt: z.number(),
    imageWidth: z.number(),
    imageHeight: z.number(),
    imageDataUri: z.string(),
    texts: z.array(textElementSchema),
    regions: z.array(regionCandidateSchema),
    savedOperations: z.array(editOperationSchema),
    allPagesOperations: z.record(z.string(), z.array(editOperationSchema)).optional(),
    hasBackup: z.boolean(),
    sidecarPath: z.string(),
    sourceMtimeMs: z.number(),
  }),
});

export const previewFigureRpc = defineRpc({
  name: "fig.preview",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    pageIndex: z.number().int().min(0).default(0),
    dpi: z.number().int().min(72).max(600).default(220),
    operations: z.array(editOperationSchema),
    showCommentPins: z.boolean().optional(),
  }),
  output: z.object({
    imageWidth: z.number(),
    imageHeight: z.number(),
    imageDataUri: z.string(),
    imageBase64: z.string(),
  }),
});

export const saveFigureRpc = defineRpc({
  name: "fig.save",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    pageIndex: z.number().int().min(0).default(0),
    mode: z.enum(["overwrite", "copy"]).default("overwrite"),
    customOutputPath: z.string().optional(),
    operations: z.array(editOperationSchema),
    pagesOperations: z.record(z.string(), z.array(editOperationSchema)).optional(),
  }),
  output: z.object({
    savedPath: z.string(),
    backupPath: z.string().nullable(),
    sidecarPath: z.string(),
    createdBackup: z.boolean(),
  }),
});

export const revertFigureRpc = defineRpc({
  name: "fig.revert",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
  }),
  output: z.object({
    reverted: z.boolean(),
    path: z.string(),
  }),
});

export const findSourcesRpc = defineRpc({
  name: "fig.sources",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    searchTerms: z.array(z.string()).default([]),
  }),
  output: z.object({
    matches: z.array(sourceMatchSchema),
  }),
});

export const savePreviewPngRpc = defineRpc({
  name: "fig.save_preview",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    imageBase64: z.string(),
    pageNumber: z.number().int().min(1).optional(),
  }),
  output: z.object({
    previewPath: z.string(),
  }),
});

export const pageThumbnailSchema = z.object({
  pageIndex: z.number(),
  widthPt: z.number(),
  heightPt: z.number(),
  rotation: z.number(),
  imageDataUri: z.string(),
});
export type PageThumbnail = z.infer<typeof pageThumbnailSchema>;

export const thumbnailsRpc = defineRpc({
  name: "fig.thumbnails",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    maxPages: z.number().int().min(1).max(60).default(40),
  }),
  output: z.object({
    pageCount: z.number(),
    thumbnails: z.array(pageThumbnailSchema),
  }),
});

export const pageOpActionSchema = z.enum([
  "rotate_cw",
  "rotate_ccw",
  "duplicate",
  "delete",
  "move_up",
  "move_down",
  "insert_blank",
]);
export type PageOpAction = z.infer<typeof pageOpActionSchema>;

export const pageOpRpc = defineRpc({
  name: "fig.page_op",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
    pageIndex: z.number().int().min(0),
    action: pageOpActionSchema,
    pagesOperations: z.record(z.string(), z.array(editOperationSchema)).optional(),
  }),
  output: z.object({
    pageCount: z.number(),
    newPageIndex: z.number(),
    createdBackup: z.boolean(),
  }),
});

export const workspaceImageEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  folder: z.string(),
  ext: z.string(),
  sizeBytes: z.number(),
});
export type WorkspaceImageEntry = z.infer<typeof workspaceImageEntrySchema>;

export const listImagesRpc = defineRpc({
  name: "fig.list_images",
  input: z.object({
    workspaceId: z.string(),
    query: z.string().optional(),
  }),
  output: z.object({
    images: z.array(workspaceImageEntrySchema),
  }),
});

export const readHtmlRpc = defineRpc({
  name: "fig.read_html",
  input: z.object({
    workspaceId: z.string(),
    path: z.string(),
  }),
  output: z.object({
    path: z.string(),
    html: z.string(),
    linkedFiles: z.array(z.string()),
    mtimeMs: z.number(),
  }),
});

export const searchFigureAttachmentsRpc = defineRpc({
  name: "fig.attachments",
  input: z.object({
    query: z.string().optional(),
  }),
  output: PluginAttachmentSearchPayloadSchema,
});
