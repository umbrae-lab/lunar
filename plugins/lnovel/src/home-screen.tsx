import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { usePlugin, useT } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  EmptyState,
  Icon,
  IconButton,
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

import { LnovelClient, parseNovelId } from './client';
import type { LnovelTop, LnovelTopItem } from './models';
import { ACTION_SIZE, CoverFrame, errorMessage, LoadingView, RETRY_ICON, SectionHeader } from './parts';

/** Book covers are portrait; the list keeps every card on one baseline. */
const COVER_ASPECT_RATIO = 3 / 4;
const COVER_WIDTH = 72;

export function HomeScreen() {
  const t = useT();
  const ctx = usePlugin();
  const client = useMemo(() => new LnovelClient(ctx.network), [ctx.network]);
  const request = useRef<AbortController | undefined>(undefined);
  const [bookId, setBookId] = useState('');
  const [top, setTop] = useState<LnovelTop>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [searchError, setSearchError] = useState('');

  useEffect(() => {
    void loadTop();
    return () => request.current?.abort();
  }, [client]);

  async function loadTop() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError('');
    try {
      const loaded = await client.top(controller.signal);
      if (!controller.signal.aborted) setTop(loaded);
    } catch (reason) {
      if (controller.signal.aborted) return;
      // A failed refresh keeps the ranking already on screen.
      setError(errorMessage(reason));
      ctx.ui.toast(t('feed.failed'), 'danger');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  function updateBookId(value: string) {
    setBookId(value);
    if (searchError) setSearchError('');
  }

  function submitId() {
    const nid = parseNovelId(bookId);
    if (nid === undefined) {
      setSearchError(t('search.invalid'));
      return;
    }
    setSearchError('');
    ctx.ui.openRoute('book', { id: String(nid) });
  }

  const openBook = (nid: number) => ctx.ui.openRoute('book', { id: String(nid) });

  let content: ReactNode;
  if (top) {
    const refresh = loading ? (
      <Stack align="center" justify="center" style={{ width: ACTION_SIZE, height: ACTION_SIZE }}>
        <Spinner size="sm" />
      </Stack>
    ) : (
      <IconButton icon={RETRY_ICON} accessibilityLabel={t('feed.refresh')} onPress={() => void loadTop()} />
    );
    content = (
      <Stack gap="sm">
        <SectionHeader title={t('feed.title')} count={t('feed.count', { count: top.items.length })} action={refresh} />
        {top.items.length === 0 ? (
          <EmptyState icon="book" title={t('feed.empty')} />
        ) : (
          <Stack gap="sm">
            {top.items.map((item) => (
              <BookCard key={item.nid} item={item} onOpen={openBook} />
            ))}
          </Stack>
        )}
      </Stack>
    );
  } else if (loading) {
    content = <LoadingView label={t('feed.loading')} />;
  } else {
    content = (
      <EmptyState
        icon="info"
        title={t('feed.failed')}
        description={error}
        action={{ label: t('feed.retry'), onPress: () => void loadTop() }}
      />
    );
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

function BookCard({ item, onOpen }: { readonly item: LnovelTopItem; readonly onOpen: (nid: number) => void }) {
  const t = useT();
  const meta = [item.author, item.library, item.status].filter((value): value is string => Boolean(value)).join(' · ');
  const label = item.rank ? t('feed.rankLabel', { rank: item.rank, title: item.title }) : item.title;
  return (
    <Pressable accessibilityLabel={label} onPress={() => onOpen(item.nid)}>
      <Surface padding="sm">
        <Row gap="md" align="start">
          {item.cover ? (
            <CoverFrame>
              <Image
                source={{ uri: item.cover }}
                aspectRatio={COVER_ASPECT_RATIO}
                rounded="md"
                style={{ width: COVER_WIDTH }}
              />
            </CoverFrame>
          ) : (
            <Surface
              tone="secondary"
              padding="none"
              style={{
                width: COVER_WIDTH,
                aspectRatio: COVER_ASPECT_RATIO,
                alignItems: 'center',
                justifyContent: 'center',
              }}>
              <Icon name="book" size={24} tone="muted" />
            </Surface>
          )}
          <Stack gap="xs" style={{ flex: 1 }}>
            <Row gap="xs" align="start">
              {item.rank ? (
                <Text weight="bold" style={{ minWidth: 22 }}>
                  {item.rank}
                </Text>
              ) : null}
              <Text weight="semibold" numberOfLines={2} style={{ flex: 1 }}>
                {item.title}
              </Text>
            </Row>
            {Boolean(meta) && (
              <Text size="xs" tone="muted" numberOfLines={1}>
                {meta}
              </Text>
            )}
            {item.latestChapter ? (
              <Text size="xs" tone="muted" numberOfLines={1}>
                {t('feed.latest', { title: item.latestChapter })}
              </Text>
            ) : null}
            {item.description ? (
              <Text size="xs" numberOfLines={2}>
                {item.description}
              </Text>
            ) : null}
          </Stack>
        </Row>
      </Surface>
    </Pressable>
  );
}
