import { useEffect, useMemo, useRef, useState } from 'react';
import { usePlugin, useT } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  EmptyState,
  Icon,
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
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [searchError, setSearchError] = useState('');

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    void loadTop(true);
  }, [client]);

  async function loadTop(initial: boolean) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    if (initial) setLoading(true);
    else setRefreshing(true);
    setError('');
    try {
      const loaded = await client.top(controller.signal);
      if (!controller.signal.aborted) setTop(loaded);
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason));
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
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

  return (
    <ScrollArea padding="md" gap="lg">
      <Stack gap="sm">
        <Row gap="sm" align="center">
          <Stack style={{ flex: 1 }}>
            <TextField
              value={bookId}
              placeholder={t('search.placeholder')}
              keyboardType="text"
              onChangeText={updateBookId}
              onSubmit={submitId}
            />
          </Stack>
          <Button icon="search" onPress={submitId}>
            {t('search.submit')}
          </Button>
        </Row>
        <Text size="xs" tone="muted">
          {t('search.hint')}
        </Text>
        {Boolean(searchError) && (
          <Text size="xs" tone="danger">
            {searchError}
          </Text>
        )}
      </Stack>

      {loading ? (
        <Row gap="sm" align="center">
          <Spinner />
          <Text tone="muted">{t('feed.loading')}</Text>
        </Row>
      ) : top ? (
        <Stack gap="sm">
          <Row justify="between" align="center" gap="sm">
            <Stack gap="xs">
              <Text size="lg" weight="semibold">
                {t('feed.title')}
              </Text>
              <Text size="xs" tone="muted">
                {t('feed.count', { count: top.items.length })}
              </Text>
            </Stack>
            <Button variant="ghost" size="sm" disabled={refreshing} onPress={() => void loadTop(false)}>
              {refreshing ? t('feed.loading') : t('feed.refresh')}
            </Button>
          </Row>
          {top.items.length === 0 ? (
            <EmptyState icon="book" title={t('feed.empty')} />
          ) : (
            top.items.map((item) => <BookCard key={item.nid} item={item} onOpen={openBook} />)
          )}
        </Stack>
      ) : (
        <EmptyState
          icon="info"
          title={t('feed.failed')}
          description={error}
          action={{ label: t('feed.retry'), onPress: () => void loadTop(true) }}
        />
      )}

      {Boolean(error) && Boolean(top) && (
        <Surface tone="secondary" padding="md">
          <Stack gap="sm">
            <Text tone="danger">{error}</Text>
            <Button variant="ghost" onPress={() => void loadTop(false)}>
              {t('feed.retry')}
            </Button>
          </Stack>
        </Surface>
      )}

      <Text size="xs" tone="muted">
        {t('state.notice')}
      </Text>
    </ScrollArea>
  );
}

function BookCard({ item, onOpen }: { readonly item: LnovelTopItem; readonly onOpen: (nid: number) => void }) {
  const t = useT();
  const meta = [item.author, item.library, item.status].filter((value): value is string => Boolean(value)).join(' · ');
  return (
    <Pressable accessibilityLabel={item.title} onPress={() => onOpen(item.nid)}>
      <Surface tone="secondary" padding="sm">
        <Row gap="sm" align="start">
          {item.cover ? (
            <Image
              source={{ uri: item.cover }}
              aspectRatio={COVER_ASPECT_RATIO}
              rounded="md"
              accessibilityLabel={item.title}
              style={{ width: COVER_WIDTH }}
            />
          ) : (
            <Surface
              tone="default"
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
            <Row gap="xs" align="center">
              {item.rank ? (
                <Text size="xs" tone="accent" weight="semibold">
                  #{item.rank}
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

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
