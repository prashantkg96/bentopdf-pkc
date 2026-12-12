/**
 * Byte-level PDF forensics — a read-only superset of "View Metadata".
 *
 * View Metadata (pdf.js) shows the Info dictionary, form fields and XMP. This
 * reads the raw file structure instead, to surface what a document already
 * contains but does not advertise: whether it was modified after creation
 * (incremental updates, a changed file /ID), whether it carries active content
 * (JavaScript, launch/URI actions, embedded files) that matters for safety, and
 * basic structural facts (version, linearization, encryption, object counts).
 *
 * It is deliberately a static scan of bytes the file already holds. It never
 * fetches anything, never phones home, and does nothing to identify a person —
 * it only reports structure. The scan reads markers out of the raw bytes, so a
 * few counts are heuristic (a token can appear inside a stream); the labels say
 * so where it matters, and the point is to flag "look here", not to be a parser.
 *
 * Kept DOM-free so it can be unit-tested over crafted inputs.
 */

export type ForensicSeverity = 'info' | 'notice' | 'warning';

export interface ForensicFlag {
  severity: ForensicSeverity;
  label: string;
  detail: string;
}

export interface PdfFileIds {
  original: string | null;
  current: string | null;
  changed: boolean;
}

export interface PdfForensics {
  valid: boolean;
  version: string | null;
  fileSize: number;
  linearized: boolean;
  encrypted: boolean;
  revisions: number;
  incrementalUpdates: number;
  fileIds: PdfFileIds;
  counts: {
    indirectObjects: number;
    streams: number;
    xrefStreams: number;
    objectStreams: number;
  };
  interactive: {
    acroForm: boolean;
    xfa: boolean;
  };
  signatures: number;
  activeContent: {
    javascript: boolean;
    openAction: boolean;
    additionalActions: boolean;
    launch: boolean;
    uri: boolean;
    embeddedFiles: boolean;
  };
  flags: ForensicFlag[];
}

/** Decode bytes as latin1 so every byte maps to one char for marker scanning. */
function toLatin1(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return out;
}

function countMatches(text: string, re: RegExp): number {
  const m = text.match(re);
  return m ? m.length : 0;
}

/**
 * Analyze raw PDF bytes. Returns `valid: false` (with everything else at its
 * empty default) when the file does not begin with a PDF header.
 */
export function analyzePdfForensics(bytes: Uint8Array): PdfForensics {
  const empty: PdfForensics = {
    valid: false,
    version: null,
    fileSize: bytes.length,
    linearized: false,
    encrypted: false,
    revisions: 0,
    incrementalUpdates: 0,
    fileIds: { original: null, current: null, changed: false },
    counts: {
      indirectObjects: 0,
      streams: 0,
      xrefStreams: 0,
      objectStreams: 0,
    },
    interactive: { acroForm: false, xfa: false },
    signatures: 0,
    activeContent: {
      javascript: false,
      openAction: false,
      additionalActions: false,
      launch: false,
      uri: false,
      embeddedFiles: false,
    },
    flags: [],
  };

  const head = toLatin1(bytes.subarray(0, 2048));
  const headerMatch = head.match(/%PDF-(\d\.\d)/);
  if (!headerMatch) return empty;

  const text = toLatin1(bytes);

  const version = headerMatch[1];
  const linearized = /\/Linearized\b/.test(head);
  const encrypted = /\/Encrypt\b/.test(text);
  const revisions = countMatches(text, /%%EOF/g);
  const incrementalUpdates = Math.max(0, revisions - 1);

  // File identifiers: /ID [ <hex> <hex> ]. The first element should stay
  // constant across updates; the second changes each save. We take the first
  // trailer's first id as "original" and the last trailer's second id as
  // "current": a difference means the file was changed after it was created.
  const idRe = /\/ID\s*\[\s*<([0-9A-Fa-f]*)>\s*<([0-9A-Fa-f]*)>\s*\]/g;
  let idMatch: RegExpExecArray | null;
  let firstOriginal: string | null = null;
  let lastCurrent: string | null = null;
  while ((idMatch = idRe.exec(text)) !== null) {
    if (firstOriginal === null) firstOriginal = idMatch[1].toUpperCase();
    lastCurrent = idMatch[2].toUpperCase();
  }
  const idChanged =
    firstOriginal !== null &&
    lastCurrent !== null &&
    firstOriginal !== lastCurrent;

  const counts = {
    indirectObjects: countMatches(text, /\b\d+\s+\d+\s+obj\b/g),
    streams: countMatches(text, /\bstream\r?\n/g),
    xrefStreams: countMatches(text, /\/Type\s*\/XRef\b/g),
    objectStreams: countMatches(text, /\/Type\s*\/ObjStm\b/g),
  };

  const interactive = {
    acroForm: /\/AcroForm\b/.test(text),
    xfa: /\/XFA\b/.test(text),
  };
  const signatures = countMatches(text, /\/ByteRange\b/g);

  const activeContent = {
    javascript: /\/JavaScript\b/.test(text) || /\/JS\b/.test(text),
    openAction: /\/OpenAction\b/.test(text),
    additionalActions: /\/AA\b/.test(text),
    launch: /\/Launch\b/.test(text),
    uri: /\/URI\b/.test(text),
    embeddedFiles: /\/EmbeddedFile\b/.test(text) || /\/Filespec\b/.test(text),
  };

  const flags: ForensicFlag[] = [];
  if (incrementalUpdates > 0 || idChanged) {
    flags.push({
      severity: 'notice',
      label: 'Modified after creation',
      detail:
        `This file has ${revisions} saved revision` +
        `${revisions === 1 ? '' : 's'}` +
        (idChanged ? ' and its file identifier changed since creation' : '') +
        '. Earlier content may still be recoverable with "Recover PDF Revisions".',
    });
  }
  if (activeContent.javascript) {
    flags.push({
      severity: 'warning',
      label: 'Contains JavaScript',
      detail:
        'The document embeds JavaScript. PDF viewers may run it; treat an unexpected file with care.',
    });
  }
  if (activeContent.launch) {
    flags.push({
      severity: 'warning',
      label: 'Launch action',
      detail:
        'The document can ask a viewer to launch an external program or file. This is a common abuse vector.',
    });
  }
  if (activeContent.openAction || activeContent.additionalActions) {
    flags.push({
      severity: 'notice',
      label: 'Automatic actions',
      detail:
        'The document defines actions that run on open or on events (/OpenAction or /AA).',
    });
  }
  if (activeContent.uri) {
    flags.push({
      severity: 'notice',
      label: 'External links',
      detail: 'The document contains URI (web link) actions.',
    });
  }
  if (activeContent.embeddedFiles) {
    flags.push({
      severity: 'notice',
      label: 'Embedded files',
      detail:
        'The document carries one or more embedded file attachments inside it.',
    });
  }
  if (encrypted) {
    flags.push({
      severity: 'info',
      label: 'Encrypted',
      detail:
        'The document has an encryption dictionary (a password and/or permission lock).',
    });
  }
  if (signatures > 0) {
    flags.push({
      severity: 'info',
      label: 'Digital signature',
      detail: `The document contains ${signatures} signature byte-range${
        signatures === 1 ? '' : 's'
      }.`,
    });
  }

  return {
    valid: true,
    version,
    fileSize: bytes.length,
    linearized,
    encrypted,
    revisions,
    incrementalUpdates,
    fileIds: {
      original: firstOriginal,
      current: lastCurrent,
      changed: idChanged,
    },
    counts,
    interactive,
    signatures,
    activeContent,
    flags,
  };
}
