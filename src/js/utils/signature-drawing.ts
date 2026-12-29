// PKC: making and showing saved signatures outside the PDF viewer (My signatures).
//
// Sign PDF's dialog turns a drawing, typed text or a picture into pdf.js's own
// compressed outlines (SignatureExtractor), and stores those. This page must
// produce exactly the same thing, so it loads the SAME pdf.js build the viewer
// runs (public/pdfjs-viewer/pdf.mjs, 5.4.296), not the npm pdfjs-dist the
// other tools import: the two encode identically, but the npm build's base64
// relies on Uint8Array.toBase64, which older browsers lack, while the viewer's
// copy carries its own fallback.
//
// Every call below mirrors one in public/pdfjs-viewer/viewer-pkc.mjs's
// SignatureManager (#getOutlineForDraw, #getOutlineForType, #extractSignature,
// #add and #addToolbarButton), with the page size taken from the drawing itself.

export interface DrawnLines {
  width: number;
  height: number;
  thickness: number;
  curves: { points: number[] }[];
}

/** What SignatureExtractor.processDrawnLines returns. */
export interface OutlineData {
  outline: { viewBox: string; toSVGPath(): string };
  newCurves: number[][];
  areContours: boolean;
  thickness: number;
  width: number;
  height: number;
}

/** The part of pdf.js's SignatureExtractor this page uses. */
export interface ExtractorLike {
  processDrawnLines(args: {
    lines: {
      curves: { points: number[] | Float32Array }[];
      thickness?: number;
      width: number;
      height: number;
    };
    pageWidth: number;
    pageHeight: number;
    rotation: number;
    innerMargin: number;
    mustSmooth: boolean;
    areContours: boolean;
  }): OutlineData | null;
  extractContoursFromText(
    text: string,
    font: { fontFamily: string; fontStyle: string; fontWeight: string },
    pageWidth: number,
    pageHeight: number,
    rotation: number,
    innerMargin: number
  ): OutlineData | null;
  process(
    bitmap: ImageBitmap,
    pageWidth: number,
    pageHeight: number,
    rotation: number,
    innerMargin: number
  ): OutlineData | null;
  compressSignature(args: {
    outlines: number[][];
    areContours: boolean;
    thickness: number;
    width: number;
    height: number;
  }): Promise<string>;
  decompressSignature(data: string): Promise<{
    outlines: Float32Array[] | number[][];
    areContours: boolean;
    thickness: number;
    width: number;
    height: number;
  } | null>;
}

/** The typed signature's look, as the viewer's #addSignatureTypeInput. */
export const TYPED_FONT = {
  fontFamily:
    "'Brush script', 'Apple Chancery', 'Segoe script', 'Freestyle Script', 'Palace Script MT', 'Brush Script MT', TK, cursive, serif",
  fontStyle: 'italic',
  fontWeight: '400',
};

/** A page large enough that the outline keeps the drawing's detail. */
const PAGE = 1000;

let extractorPromise: Promise<ExtractorLike> | null = null;

/** pdf.js's SignatureExtractor, from the viewer's own copy of pdf.js. */
export function loadExtractor(): Promise<ExtractorLike> {
  extractorPromise ||= import(
    /* @vite-ignore */ new URL(
      `${import.meta.env.BASE_URL}pdfjs-viewer/pdf.mjs`,
      window.location.origin
    ).href
  ).then((m) => m.SignatureExtractor as ExtractorLike);
  return extractorPromise;
}

export function fromDrawing(
  ex: ExtractorLike,
  lines: DrawnLines
): OutlineData | null {
  if (!lines.curves.length) return null;
  return ex.processDrawnLines({
    lines,
    pageWidth: PAGE,
    pageHeight: PAGE,
    rotation: 0,
    innerMargin: 0,
    mustSmooth: false,
    areContours: false,
  });
}

export function fromText(ex: ExtractorLike, text: string): OutlineData | null {
  const t = text.trim();
  if (!t) return null;
  return ex.extractContoursFromText(t, TYPED_FONT, PAGE, PAGE, 0, 0);
}

export const PICTURE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/svg+xml',
];

async function bitmapOf(file: Blob): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    // An SVG has no pixels of its own: draw it through an <img> first.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return await createImageBitmap(img);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

export async function fromPicture(
  ex: ExtractorLike,
  file: Blob
): Promise<OutlineData | null> {
  const bitmap = await bitmapOf(file);
  try {
    return ex.process(bitmap, PAGE, PAGE, 0, 0);
  } finally {
    bitmap.close?.();
  }
}

/** The stored form, exactly as Sign PDF's dialog saves it. */
export function compress(ex: ExtractorLike, o: OutlineData): Promise<string> {
  return ex.compressSignature({
    outlines: o.newCurves,
    areContours: o.areContours,
    thickness: o.thickness,
    width: o.width,
    height: o.height,
  });
}

export interface SignaturePicture {
  viewBox: string;
  d: string;
  /** Filled shapes (typed or a picture), not pen strokes (drawn). */
  areContours: boolean;
}

export function pictureOf(o: OutlineData): SignaturePicture {
  return {
    viewBox: o.outline.viewBox,
    d: o.outline.toSVGPath(),
    areContours: o.areContours,
  };
}

/** A saved signature's picture, as Sign PDF's list of saved signatures draws it. */
export async function pictureOfSaved(
  ex: ExtractorLike,
  signatureData: string
): Promise<SignaturePicture | null> {
  const data = await ex
    .decompressSignature(signatureData)
    .catch((): null => null);
  if (!data) return null;
  const { outlines, areContours, thickness, width, height } = data;
  const maxDim = Math.max(width, height);
  const o = ex.processDrawnLines({
    lines: {
      curves: Array.from(
        outlines as ArrayLike<number[] | Float32Array>,
        (points) => ({ points })
      ),
      thickness,
      width,
      height,
    },
    pageWidth: maxDim,
    pageHeight: maxDim,
    rotation: 0,
    innerMargin: 0,
    mustSmooth: false,
    areContours,
  });
  return o ? pictureOf(o) : null;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An <svg> showing the signature: strokes for a drawing, filled shapes otherwise. */
export function signatureSvg(
  p: SignaturePicture,
  label: string
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', p.viewBox);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.classList.add('pkc-signature-svg');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', p.d);
  if (p.areContours) {
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '0.5');
  } else {
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  path.setAttribute('vector-effect', 'non-scaling-stroke');
  svg.append(path);
  return svg;
}
