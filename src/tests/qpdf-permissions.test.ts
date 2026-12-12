import { describe, it, expect } from 'vitest';
import { buildPermissionFlags } from '../js/utils/qpdf-permissions';

const ALL_ALLOWED = {
  printing: true,
  copying: true,
  modifying: true,
  annotating: true,
  fillingForms: true,
  documentAssembly: true,
};

describe('buildPermissionFlags', () => {
  it('emits no flags when every action is allowed', () => {
    expect(buildPermissionFlags(ALL_ALLOWED)).toEqual([]);
  });

  it('maps each disallowed action to exactly its own qpdf flag', () => {
    expect(buildPermissionFlags({ ...ALL_ALLOWED, printing: false })).toEqual([
      '--print=none',
    ]);
    expect(buildPermissionFlags({ ...ALL_ALLOWED, copying: false })).toEqual([
      '--extract=n',
    ]);
    expect(buildPermissionFlags({ ...ALL_ALLOWED, annotating: false })).toEqual(
      ['--annotate=n']
    );
    expect(
      buildPermissionFlags({ ...ALL_ALLOWED, fillingForms: false })
    ).toEqual(['--form=n']);
    expect(
      buildPermissionFlags({ ...ALL_ALLOWED, documentAssembly: false })
    ).toEqual(['--assemble=n']);
  });

  it('maps "modifying" to --modify-other=n only, never the coarse --modify=none', () => {
    const flags = buildPermissionFlags({ ...ALL_ALLOWED, modifying: false });
    expect(flags).toEqual(['--modify-other=n']);
    expect(flags).not.toContain('--modify=none');
  });

  it('does NOT disable annotating/forms/assembly just because modifying is off (the old bug)', () => {
    // Previously `--modify=none` turned these off regardless of their checkboxes.
    const flags = buildPermissionFlags({
      ...ALL_ALLOWED,
      modifying: false, // only "Allow Modifying" unchecked
    });
    expect(flags).not.toContain('--annotate=n');
    expect(flags).not.toContain('--form=n');
    expect(flags).not.toContain('--assemble=n');
  });

  it('never emits --extract=n twice (copying and extraction are one control now)', () => {
    const flags = buildPermissionFlags({ ...ALL_ALLOWED, copying: false });
    expect(flags.filter((f) => f === '--extract=n')).toHaveLength(1);
  });

  it('emits all six flags when everything is disallowed', () => {
    expect(
      buildPermissionFlags({
        printing: false,
        copying: false,
        modifying: false,
        annotating: false,
        fillingForms: false,
        documentAssembly: false,
      })
    ).toEqual([
      '--print=none',
      '--extract=n',
      '--annotate=n',
      '--form=n',
      '--assemble=n',
      '--modify-other=n',
    ]);
  });
});
