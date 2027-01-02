'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  addBlock,
  isAsking,
  type FlashElement,
  type MentionElement,
} from '@/lib/flash-composer/elements';
import { MAX_ELEMENTS, MAX_INTERACTIVE, MAX_MENTIONS } from '@/lib/flash-composer/limits';
import {
  blankDraft,
  draftOf,
  elementOf,
  mentionName,
  newUuid,
  stickerPlace,
  type AskingDraft,
} from '@/lib/flash-composer/stickers';

export type EditorPanel =
  'none' | 'sticker' | 'mention' | 'place' | 'stickers' | 'text' | 'adjust' | 'draw';

type Options = {
  elements: readonly FlashElement[];
  commit: (next: readonly FlashElement[]) => void;
  setPanel: (panel: EditorPanel) => void;
  setSelectedId: (id: string | null) => void;
  /** Where the focus goes once the editor is back on screen: an element's id, or the Text button. */
  wantFocus: (id: string | null) => void;
  announce: (text: string) => void;
};

/** The poll, question, slider and mention of the editor: adding, editing, and what each one says. */
export function useStickerEditing({
  elements,
  commit,
  setPanel,
  setSelectedId,
  wantFocus,
  announce,
}: Options) {
  const t = useTranslations('FlashComposer');
  const [editing, setEditing] = useState<{ id: string | null; draft: AskingDraft } | null>(null);

  /** Why this kind cannot be added, said aloud; false when it can. */
  function refused(kind: AskingDraft['kind'] | 'mention'): boolean {
    const why = addBlock(elements, kind);
    if (why === 'elements') announce(t('editor.elementsLimit', { max: MAX_ELEMENTS }));
    else if (why === 'asking') announce(t('stickers.askingFull', { max: MAX_INTERACTIVE }));
    else if (why === 'mentions') announce(t('stickers.mentionsFull', { max: MAX_MENTIONS }));
    return why !== null;
  }

  /** A new poll, question or slider: opens its layer. */
  function begin(kind: AskingDraft['kind']) {
    if (refused(kind)) return;
    setEditing({ id: null, draft: blankDraft(kind) });
    setPanel('sticker');
  }

  /** Reopens a sticker that is already on the frame. */
  function edit(id: string) {
    const found = elements.find((element) => element.id === id);
    if (!found || !isAsking(found)) return;
    setEditing({ id, draft: draftOf(found) });
    setPanel('sticker');
  }

  function finish(draft: AskingDraft) {
    const current = editing;
    setEditing(null);
    setPanel('none');
    if (!current) return;
    if (current.id === null) {
      if (addBlock(elements, draft.kind)) return;
      const added = elementOf(newUuid(), draft, {
        ...stickerPlace(elements, draft.kind),
        scale: 1,
        rotation: 0,
      });
      commit([...elements, added]);
      setSelectedId(added.id);
      wantFocus(added.id);
      return announce(t('editor.announce.stickerAdded'));
    }
    const id = current.id;
    commit(
      elements.map((element) =>
        element.id === id && isAsking(element)
          ? elementOf(id, draft, {
              x: element.x,
              y: element.y,
              scale: element.scale,
              rotation: element.rotation,
            })
          : element,
      ),
    );
    wantFocus(id);
    announce(t('editor.announce.stickerChanged'));
  }

  /** Cancel and Escape: nothing changes. */
  function cancel() {
    const id = editing?.id ?? null;
    setEditing(null);
    setPanel('none');
    wantFocus(id);
  }

  function addMention(nickname: string) {
    if (refused('mention')) return;
    const name = mentionName(nickname);
    if (
      elements.some(
        (element) => element.kind === 'mention' && mentionName(element.nickname) === name,
      )
    ) {
      return;
    }
    const added: MentionElement = {
      id: newUuid(),
      kind: 'mention',
      nickname: nickname.trim().replace(/^@/, ''),
      ...stickerPlace(elements, 'mention'),
      scale: 1,
      rotation: 0,
    };
    commit([...elements, added]);
    setPanel('none');
    setSelectedId(added.id);
    wantFocus(added.id);
    announce(t('editor.announce.mentionAdded'));
  }

  return { editing, begin, edit, finish, cancel, addMention, refused };
}
