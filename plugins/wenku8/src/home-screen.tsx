import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePlugin, useT, type Translate } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  EmptyState,
  Image,
  Pressable,
  Row,
  ScrollArea,
  Stack,
  Text,
  TextField,
} from '@umbrae-labs/lunar-plugin-sdk/ui';

import { coverUrl, parseBookId, Wenku8Client } from './client';
import type { Wenku8FeedSection } from './models';
import { CoverFrame, errorMessage, LoadingView, SectionHeader } from './parts';

/** Book covers are portrait, and the grid keeps every card on one baseline. */
const COVER_ASPECT_RATIO = 2 / 3;
const COLUMN_COUNT = 3;

type FeedState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly sections: readonly Wenku8FeedSection[] }
  | { readonly kind: 'failed'; readonly message: string };

export function HomeScreen() {
  const t = useT();
  const ctx = usePlugin();
  const client = useMemo(() => new Wenku8Client(ctx.network), [ctx.network]);
  const request = useRef<AbortController | undefined>(undefined);
  const [bookId, setBookId] = useState('');
  const [searchError, setSearchError] = useState('');
  const [feed, setFeed] = useState<FeedState>({ kind: 'loading' });

  useEffect(() => {
    void loadFeed();
    return () => request.current?.abort();
  }, [client]);

  async function loadFeed() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setFeed({ kind: 'loading' });
    try {
      const sections = await client.feed(controller.signal);
      if (!controller.signal.aborted) setFeed({ kind: 'ready', sections });
    } catch (reason) {
      if (controller.signal.aborted) return;
      setFeed({ kind: 'failed', message: errorMessage(reason) });
      ctx.ui.toast(t('feed.failed'), 'danger');
    }
  }

  function updateBookId(value: string) {
    setBookId(value);
    if (searchError) setSearchError('');
  }

  function submitId() {
    const id = parseBookId(bookId);
    if (!id) {
      setSearchError(t('search.invalid'));
      return;
    }
    setSearchError('');
    ctx.ui.openRoute('book', { id });
  }

  const openBook = (id: string) => ctx.ui.openRoute('book', { id });
  const retry = { label: t('feed.retry'), onPress: () => void loadFeed() };

  let content: ReactNode;
  if (feed.kind === 'loading') {
    content = <LoadingView label={t('feed.loading')} />;
  } else if (feed.kind === 'failed') {
    content = <EmptyState icon="info" title={t('feed.failed')} description={feed.message} action={retry} />;
  } else if (feed.sections.length === 0) {
    content = <EmptyState icon="book" title={t('feed.empty')} action={retry} />;
  } else {
    content = feed.sections.map((section) => <FeedSectionView key={section.id} section={section} onOpen={openBook} />);
  }

  return (
    <ScrollArea padding="lg" gap="xl">
      <SearchBar value={bookId} error={searchError} onChangeText={updateBookId} onSubmit={submitId} />
      {content}
      <Text size="xs" tone="muted">
        {t('state.notice')}
      </Text>
    </ScrollArea>
  );
}

/** The field and its button share one row; the line below shows either the hint or the error. */
function SearchBar({
  value,
  error,
  onChangeText,
  onSubmit,
}: {
  readonly value: string;
  readonly error: string;
  readonly onChangeText: (value: string) => void;
  readonly onSubmit: () => void;
}) {
  const t = useT();
  return (
    <Stack gap="xs">
      <Row gap="sm" align="center">
        <Stack style={{ flex: 1 }}>
          <TextField
            value={value}
            placeholder={t('search.placeholder')}
            onChangeText={onChangeText}
            onSubmit={onSubmit}
          />
        </Stack>
        <Button icon="search" disabled={!value.trim()} onPress={onSubmit}>
          {t('search.submit')}
        </Button>
      </Row>
      <Text size="xs" tone={error ? 'danger' : 'muted'} style={{ paddingLeft: 4, paddingRight: 4 }}>
        {error || t('search.hint')}
      </Text>
    </Stack>
  );
}

function FeedSectionView({
  section,
  onOpen,
}: {
  readonly section: Wenku8FeedSection;
  readonly onOpen: (id: string) => void;
}) {
  const t = useT();
  const rows = useMemo(() => chunkRows(section.books, COLUMN_COUNT), [section.books]);

  return (
    <Stack gap="sm">
      <SectionHeader title={sectionLabel(t, section)} count={t('feed.count', { count: section.books.length })} />
      <Stack gap="lg">
        {rows.map((row, rowIndex) => (
          <Row key={rowIndex} gap="md" align="start">
            {row.map((book) => (
              <Stack key={book.id} style={{ flex: 1 }}>
                <Pressable accessibilityLabel={book.title} onPress={() => onOpen(book.id)}>
                  <CoverFrame>
                    <Image
                      source={{ uri: coverUrl(book.id) }}
                      aspectRatio={COVER_ASPECT_RATIO}
                      rounded="md"
                      style={{ width: '100%' }}
                    />
                  </CoverFrame>
                  <Text size="xs" weight="medium" numberOfLines={2} style={{ marginTop: 8, lineHeight: 17 }}>
                    {book.title}
                  </Text>
                </Pressable>
              </Stack>
            ))}
            {row.length < COLUMN_COUNT
              ? Array.from({ length: COLUMN_COUNT - row.length }, (_, spacerIndex) => (
                  <Stack key={`spacer-${spacerIndex}`} style={{ flex: 1 }} />
                ))
              : null}
          </Row>
        ))}
      </Stack>
    </Stack>
  );
}

function chunkRows<T>(items: readonly T[], size: number): readonly (readonly T[])[] {
  const rows: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    rows.push(items.slice(index, index + size));
  }
  return rows;
}

function sectionLabel(t: Translate, section: Wenku8FeedSection): string {
  const key = `feed.${section.id}`;
  const translated = t(key);
  return translated === key ? section.title : translated;
}
