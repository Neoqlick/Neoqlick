import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Forms use the shared row (`ChoiceRow`) for checkboxes and radios and the shared `FilePicker` for
 * files. A raw `<input type="checkbox|radio|file">` is only where a screen has a control of its
 * own that is not a form row; this list is those screens. A new form that adds a raw input fails
 * here until it uses the shared component (or is listed with its reason).
 */
const SRC = join(import.meta.dirname, '..', '..');

const OWN_CONTROLS: Record<string, string> = {
  'components/ui/FilePicker.tsx': 'the shared file input itself',
  'components/ui/Switch.tsx': 'the shared switch of a settings matrix itself',
  'components/app/ChipGroup.tsx': 'chips: a pill that is a checkbox',
  'components/swipe/NowView.tsx': 'pill choices of Now (44 px, brand-ringed when chosen)',
  'components/swipe/composer/CameraStep.tsx': 'the Flash composer’s own picker',
  'components/swipe/composer/ShareSheet.tsx': 'the Flash composer’s share sheet, on a dark surface',
  'components/swipe/HighlightCoverStep.tsx': 'the cover grid of a Highlight, over photos',
  'components/swipe/FlashViewer.tsx': 'the viewer’s own sheet, on a dark surface',
  'components/swipe/LiveStudio.tsx': 'the Live studio’s settings, on a dark surface',
  'components/swipe/ArchiveScreen.tsx': 'a selection tick over each photo of the archive',
  'components/videochat/GroupCall.tsx': 'the call’s own controls, on a dark surface',
  'components/videochat/VideochatRoom.tsx': 'the call’s own controls, on a dark surface',
  'components/cruising/LeafletMap.tsx': 'the map’s layer switches, inside the map',
  'components/app/AvatarUpload.tsx': 'a hidden input behind a button of its own (the avatar)',
  'components/adult/VerificationActions.tsx': 'the verification panel’s own picker',
  'app/[locale]/admin/videochat/ModerationKeys.tsx': 'a select-all tick in an admin table',
  'app/[locale]/admin/videochat/page.tsx': 'a row tick in an admin table',
};

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (entry) => entry.isFile() && entry.name.endsWith('.tsx') && !/\.test\./.test(entry.name),
    )
    .map((entry) => join(entry.parentPath, entry.name));
}

const raw = /type=(?:"|\{?')(?:checkbox|radio|file)(?:"|')/;

describe('forms use the shared row and file input', () => {
  const found = sources(SRC)
    .filter((path) => raw.test(readFileSync(path, 'utf8')))
    .map((path) => path.slice(SRC.length + 1).replaceAll('\\', '/'))
    .sort();

  it('has no raw checkbox, radio or file input outside the listed screens', () => {
    const unlisted = found.filter((path) => !(path in OWN_CONTROLS));
    expect(unlisted).toEqual([]);
  });

  it('lists no screen that stopped having one', () => {
    expect(Object.keys(OWN_CONTROLS).filter((path) => !found.includes(path))).toEqual([]);
  });

  it('builds the form fields on the shared components', () => {
    const read = (path: string) => readFileSync(join(SRC, path), 'utf8');
    expect(read('components/ui/Field.tsx')).toContain('<ChoiceRow {...props} kind="checkbox" />');
    expect(read('components/app/ActionForm.tsx')).toContain('<ChoiceRow');
    expect(read('components/swipe/PhotoUpload.tsx')).toContain('<FilePicker');
    expect(read('components/cruising/MediaManager.tsx')).toContain('<FilePicker');
    expect(read('app/[locale]/admin/cruising/SpotImport.tsx')).toContain('<FilePicker');
  });
});
