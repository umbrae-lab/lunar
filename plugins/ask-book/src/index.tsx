import { definePlugin, type SlotProps } from '@umbrae-labs/lunar-plugin-sdk';
import { EmptyState, Stack } from '@umbrae-labs/lunar-plugin-sdk/ui';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import { AskBookPanel } from './panel';

const PANEL_ID = 'ask';

interface Passage {
  readonly id: number;
  readonly bookRef: string;
  readonly text: string;
}

export default definePlugin({
  activate(ctx) {
    let selected: Passage | undefined;
    let sequence = 0;
    const listeners = new Set<() => void>();
    const getSnapshot = () => selected;
    const subscribe = (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const setSelection = (next: Passage | undefined) => {
      if (next === selected) return;
      selected = next;
      for (const listener of listeners) listener();
    };

    function PassagePanel({ isOpen }: SlotProps) {
      const passage = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
      const openedPassage = useRef<Passage | undefined>(undefined);
      useLayoutEffect(() => {
        if (isOpen !== false) {
          openedPassage.current = passage;
          return;
        }
        // The portal can deliver the new visibility after the selection store
        // has already published the next passage.
        const previous = openedPassage.current;
        openedPassage.current = undefined;
        if (previous && getSnapshot() === previous) setSelection(undefined);
      }, [isOpen, passage]);

      if (isOpen === false) return null;
      if (!passage)
        return (
          <Stack justify="center" style={{ flex: 1 }}>
            <EmptyState
              icon="sparkles"
              title={ctx.i18n.t('empty.title')}
              description={ctx.i18n.t('empty.description')}
            />
          </Stack>
        );
      return <AskBookPanel key={passage.id} passage={passage.text} />;
    }

    ctx.ui.registerSlot('reader.panel', PANEL_ID, PassagePanel);
    ctx.reader.on('close', ({ book }) => {
      if (selected?.bookRef !== book.ref) return;
      setSelection(undefined);
      ctx.ui.closePanel(PANEL_ID);
    });
    ctx.reader.intercept('selectionMenu', (items, { book }) => [
      ...items,
      {
        id: 'ask-book',
        title: ctx.i18n.t('selection.action'),
        icon: 'sparkles',
        onPress(snapshot) {
          if (!snapshot.text.trim()) return;
          setSelection({ id: ++sequence, bookRef: book.ref, text: snapshot.text });
          ctx.ui.openPanel(PANEL_ID);
        },
      },
    ]);
  },
});
