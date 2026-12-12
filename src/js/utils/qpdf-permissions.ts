// qpdf permission-flag builder for the Change Permissions tool.
//
// Extracted as a pure function so the mapping from the UI's "Allow …" checkboxes
// to qpdf's 256-bit (R6) permission flags can be unit-tested without a DOM or the
// qpdf WASM module.
//
// Each allowed action maps to exactly one qpdf permission bit. We deliberately do
// NOT use the coarse `--modify=none` shorthand: it turns off annotate/form/assemble/
// modify-other all at once, which silently overrode the granular checkboxes (a user
// who unchecked "Allow Modifying" but left "Allow Annotating" checked still lost
// annotations). "Allow Modifying" therefore maps to `--modify-other=n` alone, and the
// other editing permissions carry their own bits.
//
// The PDF spec has a single copy/extract permission bit, so copying and page
// extraction are one control here ("Allow Copying & Extraction") rather than two
// checkboxes that mapped to the same `--extract` flag and could contradict each other.

export interface PdfPermissions {
  /** Allow printing (any resolution). */
  printing: boolean;
  /** Allow copying/extraction of text and graphics. */
  copying: boolean;
  /** Allow general modification of the document (qpdf "modify other"). */
  modifying: boolean;
  /** Allow adding/editing annotations. */
  annotating: boolean;
  /** Allow filling in form fields. */
  fillingForms: boolean;
  /** Allow document assembly (insert/delete/rotate pages, bookmarks). */
  documentAssembly: boolean;
}

/**
 * Build the list of qpdf permission flags for the actions that are DISALLOWED.
 * A permission left enabled contributes no flag (qpdf grants it by default).
 * Returns e.g. `['--print=none', '--extract=n']`.
 */
export function buildPermissionFlags(perms: PdfPermissions): string[] {
  const flags: string[] = [];
  if (!perms.printing) flags.push('--print=none');
  if (!perms.copying) flags.push('--extract=n');
  if (!perms.annotating) flags.push('--annotate=n');
  if (!perms.fillingForms) flags.push('--form=n');
  if (!perms.documentAssembly) flags.push('--assemble=n');
  if (!perms.modifying) flags.push('--modify-other=n');
  return flags;
}
