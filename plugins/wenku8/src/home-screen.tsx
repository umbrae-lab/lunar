import { useEffect, useMemo, useState } from 'react';
import { usePlugin, useT, useTheme, type Translate } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  EmptyState,
  Image,
  Pressable,
  Row,
  ScrollArea,
  Spinner,
  Stack,
  Surface,
  Text,
  TextField,
} from '@umbrae-labs/lunar-plugin-sdk/ui';

import { coverUrl, parseBookId, Wenku8Client } from './client';
import type { Wenku8FeedSection } from './models';

/** Book covers are portrait, and the grid keeps every card on one baseline. */
const COVER_ASPECT_RATIO = 2 / 3;
const COLUMN_COUNT = 3;

export function HomeScreen() {
  const t = useT();
  const ctx = usePlugin();
  const client = useMemo(() => new Wenku8Client(ctx.network), [ctx.network]);
  const [bookId, setBookId] = useState('');
  const [sections, setSections] = useState<readonly Wenku8FeedSection[]>([]);
  const [busy, setBusy] = useState(true);
  const [searchError, setSearchError] = useState('');
  const [feedError, setFeedError] = useState('');

  useEffect(() => {
    void loadFeed();
  }, []);

  async function loadFeed() {
    setBusy(true);
    setFeedError('');
    try {
      setSections(await client.feed());
    } catch (reason) {
      setFeedError(errorMessage(reason));
    } finally {
      setBusy(false);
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

  if (busy) {
    return (
      <Stack padding="lg" gap="lg" style={{ flex: 1 }}>
        <SearchBar value={bookId} error={searchError} onChangeText={updateBookId} onSubmit={submitId} />
        <Stack align="center" justify="center" gap="md" style={{ flex: 1 }}>
          <Spinner size="md" />
          <Text size="sm" tone="muted" align="center">
            {t('search.loading')}
          </Text>
        </Stack>
      </Stack>
    );
  }

  if (sections.length === 0) {
    return (
      <Stack padding="lg" gap="lg" style={{ flex: 1 }}>
        <SearchBar value={bookId} error={searchError} onChangeText={updateBookId} onSubmit={submitId} />
        <Stack align="center" justify="center" style={{ flex: 1 }}>
          <EmptyState
            icon="search"
            title={t('feed.empty')}
            description={feedError || undefined}
            action={{ label: t('feed.retry'), onPress: () => void loadFeed() }}
          />
        </Stack>
        <Text size="xs" tone="muted" align="center">
          {t('state.notice')}
        </Text>
      </Stack>
    );
  }

  return (
    <ScrollArea padding="lg" gap="xl">
      <SearchBar value={bookId} error={searchError} onChangeText={updateBookId} onSubmit={submitId} />
      {sections.map((section) => (
        <FeedSectionView key={section.id} section={section} onOpen={openBook} />
      ))}
      {Boolean(feedError) && (
        <Surface tone="secondary" padding="md">
          <Stack gap="sm">
            <Text tone="danger">{feedError}</Text>
            <Button variant="ghost" onPress={() => setFeedError('')}>
              {t('state.dismiss')}
            </Button>
          </Stack>
        </Surface>
      )}
      <Text size="xs" tone="muted" style={{ paddingBottom: 8 }}>
        {t('state.notice')}
      </Text>
    </ScrollArea>
  );
}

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
        <Button disabled={!value.trim()} onPress={onSubmit}>
          {t('search.submit')}
        </Button>
      </Row>
      {Boolean(error) && (
        <Stack gap="xs" style={{ paddingLeft: 4 }}>
          <Text size="xs" tone="danger">
            {error}
          </Text>
          <Text size="xs" tone="muted">
            {t('search.idHint')}
          </Text>
        </Stack>
      )}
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
  const theme = useTheme();
  const rows = useMemo(() => chunkRows(section.books, COLUMN_COUNT), [section.books]);

  return (
    <Stack gap="md">
      <Text size="lg" weight="semibold">
        {sectionLabel(t, section)}
      </Text>
      <Stack gap="lg">
        {rows.map((row, rowIndex) => (
          <Row key={rowIndex} gap="md" align="start">
            {row.map((book) => (
              <Stack key={book.id} style={{ flex: 1 }}>
                <Pressable accessibilityLabel={book.title} onPress={() => onOpen(book.id)}>
                  <Stack
                    style={{
                      borderRadius: 8,
                      overflow: 'hidden',
                      backgroundColor: theme.colors.surfaceSecondary,
                      borderWidth: 0.5,
                      borderColor: theme.colors.border,
                    }}>
                    <Image
                      source={{ uri: coverUrl(book.id) }}
                      aspectRatio={COVER_ASPECT_RATIO}
                      rounded="md"
                      style={{ width: '100%' }}
                    />
                  </Stack>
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

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
