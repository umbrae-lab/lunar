import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  useDownloads,
  usePlugin,
  useT,
  useTheme,
  type DownloadInfo,
  type RouteProps,
} from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  Divider,
  EmptyState,
  IconButton,
  Image,
  Pressable,
  ProgressCircle,
  Row,
  ScrollArea,
  Spinner,
  Stack,
  Surface,
  Text,
} from '@umbrae-labs/lunar-plugin-sdk/ui';

import { coverUrl, parseBookId, Wenku8Client } from './client';
import { formatDate, planBulkDownload } from './display';
import { readVolumeDownloadSettings, volumeDownloadKey, volumeTitle, type VolumeDownloadParams } from './download';
import type { Wenku8BookDetail, Wenku8Volume } from './models';
import {
  ACTION_SIZE,
  CHECK_ICON,
  CoverFrame,
  Description,
  DOWNLOAD_ICON,
  errorMessage,
  LoadingView,
  Meta,
  RETRY_ICON,
  SectionHeader,
  TagChips,
} from './parts';

/** Book covers are portrait; the detail header keeps the cover next to the metadata. */
const COVER_ASPECT_RATIO = 2 / 3;
const DETAIL_COVER_WIDTH = 104;
const RING_SIZE = 30;

type DetailState =
  | { readonly kind: 'loading'; readonly catalog?: { readonly page: number; readonly pages: number } }
  | { readonly kind: 'ready'; readonly detail: Wenku8BookDetail }
  | { readonly kind: 'failed'; readonly message: string };

export function BookScreen({ params }: RouteProps) {
  const t = useT();
  const ctx = usePlugin();
  const client = useMemo(() => new Wenku8Client(ctx.network), [ctx.network]);
  const id = parseBookId(params.id ?? '');
  const downloads = useDownloads();
  // The newest download of each volume; the queue lists newest first.
  const volumeDownloads = useMemo(() => {
    const byKey = new Map<string, DownloadInfo>();
    for (const download of downloads) if (download.key && !byKey.has(download.key)) byKey.set(download.key, download);
    return byKey;
  }, [downloads]);
  const [state, setState] = useState<DetailState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  // Volumes whose enqueue call is still in flight, so a second tap cannot queue them twice.
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [bulkRunning, setBulkRunning] = useState(false);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    setState({ kind: 'loading' });
    void client
      .getBook(id, {
        signal: controller.signal,
        onCatalogProgress: (page, pages) => {
          if (!controller.signal.aborted) setState({ kind: 'loading', catalog: { page, pages } });
        },
      })
      .then((detail) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', detail });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: 'failed', message: errorMessage(reason) });
        ctx.ui.toast(t('book.loadFailed'), 'danger');
      });
    return () => controller.abort();
  }, [attempt, client, id]);

  if (!id) {
    return (
      <Stack align="center" justify="center" padding="xl" style={{ flex: 1 }}>
        <EmptyState icon="info" title={t('book.invalid')} description={t('search.invalid')} />
      </Stack>
    );
  }

  if (state.kind === 'loading') {
    return (
      <Stack justify="center" style={{ flex: 1 }}>
        <LoadingView label={state.catalog ? t('book.catalog', state.catalog) : t('book.loading')}>
          {state.catalog && state.catalog.pages > 1 ? <CatalogProgress {...state.catalog} /> : null}
        </LoadingView>
      </Stack>
    );
  }

  if (state.kind === 'failed') {
    return (
      <Stack align="center" justify="center" padding="xl" style={{ flex: 1 }}>
        <EmptyState
          icon="info"
          title={t('book.loadFailed')}
          description={state.message}
          action={{ label: t('feed.retry'), onPress: () => setAttempt((value) => value + 1) }}
        />
      </Stack>
    );
  }

  const { book, volumes } = state.detail;
  const keyOf = (volume: Wenku8Volume) => volumeDownloadKey(book, volume);
  const bulkPlan = planBulkDownload(
    volumes.filter((volume) => volume.chapters.length > 0 && !pending.has(keyOf(volume))),
    (volume) => volumeDownloads.get(keyOf(volume)),
  );
  const bulkCount = bulkPlan.enqueue.length + bulkPlan.resume.length;

  function setVolumesPending(keys: readonly string[], value: boolean) {
    setPending((current) => {
      const next = new Set(current);
      for (const key of keys) {
        if (value) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  }

  async function enqueue(volume: Wenku8Volume) {
    await ctx.downloads.enqueue<VolumeDownloadParams>(
      'volume',
      { book, volume, settings: readVolumeDownloadSettings(ctx.settings) },
      { title: volumeTitle(book, volume), coverUrl: book.coverUrl ?? coverUrl(book.id), key: keyOf(volume) },
    );
  }

  async function downloadVolume(volume: Wenku8Volume) {
    const confirmed = await ctx.ui.confirm({
      title: t('download.confirmTitle'),
      message: t('download.confirmMessage', { count: volume.chapters.length }),
      confirmLabel: t('download.confirm'),
    });
    if (!confirmed) return;
    const key = keyOf(volume);
    setVolumesPending([key], true);
    try {
      await enqueue(volume);
      ctx.ui.toast(t('download.queued'), 'success');
    } catch (reason) {
      ctx.ui.toast(`${t('download.failed')}: ${errorMessage(reason)}`, 'danger');
    } finally {
      setVolumesPending([key], false);
    }
  }

  async function downloadAll() {
    const chapters = bulkPlan.enqueue.reduce((sum, volume) => sum + volume.chapters.length, 0);
    const confirmed = await ctx.ui.confirm({
      title: t('download.allConfirmTitle'),
      message: t('download.allConfirmMessage', { volumes: bulkCount, chapters }),
      confirmLabel: t('download.confirm'),
    });
    if (!confirmed) return;
    const keys = bulkPlan.enqueue.map(keyOf);
    setBulkRunning(true);
    setVolumesPending(keys, true);
    let queued = 0;
    try {
      for (const downloadId of bulkPlan.resume) {
        ctx.downloads.resume(downloadId);
        queued += 1;
      }
      // One at a time: the queue runs volumes serially anyway, and a failure stops the rest.
      for (const volume of bulkPlan.enqueue) {
        await enqueue(volume);
        setVolumesPending([keyOf(volume)], false);
        queued += 1;
      }
      ctx.ui.toast(t('download.allQueued', { count: queued }), 'success');
    } catch (reason) {
      ctx.ui.toast(`${t('download.failed')}: ${errorMessage(reason)}`, 'danger');
    } finally {
      setVolumesPending(keys, false);
      setBulkRunning(false);
    }
  }

  let volumesAction: ReactNode = null;
  if (bulkCount > 0 || bulkRunning) {
    volumesAction = (
      <Button variant="ghost" size="sm" icon={DOWNLOAD_ICON} loading={bulkRunning} onPress={() => void downloadAll()}>
        {t('download.all')}
      </Button>
    );
  } else if (volumes.some((volume) => volumeDownloads.has(keyOf(volume)))) {
    volumesAction = (
      <Button variant="ghost" size="sm" onPress={() => ctx.ui.openDownloads()}>
        {t('download.openList')}
      </Button>
    );
  }

  return (
    <ScrollArea padding="lg" gap="lg">
      <Row gap="md" align="start">
        <CoverFrame>
          <Image
            source={{ uri: book.coverUrl ?? coverUrl(book.id) }}
            aspectRatio={COVER_ASPECT_RATIO}
            rounded="md"
            accessibilityLabel={t('book.cover', { title: book.title })}
            style={{ width: DETAIL_COVER_WIDTH }}
          />
        </CoverFrame>
        <Stack gap="xs" style={{ flex: 1 }}>
          <Text size="lg" weight="bold">
            {book.title || t('book.untitled')}
          </Text>
          {book.author ? <Meta icon="edit" text={t('book.author', { name: book.author })} /> : null}
          {book.category ? <Meta icon="book" text={book.category} /> : null}
          {book.status ? <Meta icon="info" text={book.status} /> : null}
          {book.updatedAt ? (
            <Meta icon="timer" text={t('book.updated', { date: formatDate(book.updatedAt, ctx.i18n.locale) })} />
          ) : null}
          {book.anime ? <Meta icon="play" text={t('book.anime')} /> : null}
          {book.heat ? <Meta icon="chart" text={t('book.heat', { grade: book.heat })} /> : null}
          {book.risingHeat ? <Meta icon="sparkles" text={t('book.rising', { grade: book.risingHeat })} /> : null}
        </Stack>
      </Row>
      <TagChips tags={book.tags ?? []} />
      {book.description ? <Description key={`description-${book.id}`} text={book.description} /> : null}
      <Stack gap="sm">
        <SectionHeader
          title={t('book.volumes')}
          count={t('book.volumeCount', { count: volumes.length })}
          action={volumesAction}
        />
        {volumes.length > 0 ? (
          <Surface padding="none">
            {volumes.map((volume, index) => {
              const key = keyOf(volume);
              return (
                <Stack key={`${volume.title}-${index}`}>
                  {index > 0 && <Divider />}
                  <VolumeRow
                    volume={volume}
                    download={volumeDownloads.get(key)}
                    enqueuing={pending.has(key)}
                    onDownload={() => void downloadVolume(volume)}
                  />
                </Stack>
              );
            })}
          </Surface>
        ) : (
          <EmptyState icon="list" title={t('book.noVolumes')} />
        )}
      </Stack>
      <Text size="xs" tone="muted">
        {t('state.notice')}
      </Text>
    </ScrollArea>
  );
}

function CatalogProgress({ page, pages }: { readonly page: number; readonly pages: number }) {
  const theme = useTheme();
  const ratio = Math.min(1, Math.max(0, page / pages));
  return (
    <Stack
      style={{
        width: '100%',
        maxWidth: 220,
        height: 4,
        borderRadius: 2,
        overflow: 'hidden',
        backgroundColor: theme.colors.surfaceSecondary,
      }}>
      <Stack
        style={{
          width: `${Math.round(ratio * 100)}%`,
          height: '100%',
          borderRadius: 2,
          backgroundColor: theme.colors.accent,
        }}
      />
    </Stack>
  );
}

/** One volume with the state of its download in Lunar's queue. */
function VolumeRow({
  volume,
  download,
  enqueuing,
  onDownload,
}: {
  readonly volume: Wenku8Volume;
  readonly download: DownloadInfo | undefined;
  readonly enqueuing: boolean;
  readonly onDownload: () => void;
}) {
  const t = useT();
  const ctx = usePlugin();
  const progress = download?.progress;
  const busySlot = (
    <Stack align="center" justify="center" style={{ width: ACTION_SIZE, height: ACTION_SIZE }}>
      <Spinner size="sm" />
    </Stack>
  );
  let status: string;
  let tone: 'muted' | 'danger' | 'success' = 'muted';
  let action: ReactNode;
  if (download && (download.status === 'queued' || download.status === 'running')) {
    if (download.phase === 'importing') {
      status = t('download.packaging');
      action = busySlot;
    } else {
      status =
        download.status === 'queued'
          ? t('download.waiting')
          : t('download.chapterProgress', {
              completed: progress?.completed ?? 0,
              total: progress?.total ?? volume.chapters.length,
            });
      action = (
        <Pressable
          accessibilityLabel={t('download.pauseLabel', { title: volume.title })}
          onPress={() => ctx.downloads.pause(download.id)}>
          <Stack align="center" justify="center" style={{ width: ACTION_SIZE, height: ACTION_SIZE }}>
            <ProgressCircle
              value={progress?.total ? progress.completed / progress.total : 0}
              size={RING_SIZE}
              accessibilityLabel={status}
            />
          </Stack>
        </Pressable>
      );
    }
  } else if (download && (download.status === 'paused' || download.status === 'failed')) {
    const paused = download.status === 'paused';
    status = paused ? t('download.paused') : t('download.failedShort');
    if (!paused) tone = 'danger';
    action = (
      <IconButton
        icon={paused ? 'play' : RETRY_ICON}
        accessibilityLabel={t(paused ? 'download.resumeLabel' : 'download.retryLabel', { title: volume.title })}
        onPress={() => ctx.downloads.resume(download.id)}
      />
    );
  } else if (download?.status === 'completed') {
    status = t('download.imported');
    tone = 'success';
    action = (
      <IconButton
        icon={CHECK_ICON}
        accessibilityLabel={t('download.openList')}
        onPress={() => ctx.ui.openDownloads()}
      />
    );
  } else if (enqueuing) {
    status = t('download.enqueuing');
    action = busySlot;
  } else {
    status = t('book.chapters', { count: volume.chapters.length });
    action = (
      <IconButton
        icon={DOWNLOAD_ICON}
        accessibilityLabel={t('download.volumeLabel', { title: volume.title })}
        disabled={volume.chapters.length === 0}
        onPress={onDownload}
      />
    );
  }
  return (
    <Row justify="between" align="center" gap="sm" padding="md">
      <Stack gap="xs" style={{ flex: 1 }}>
        <Text weight="medium">{volume.title}</Text>
        <Text size="xs" tone={tone}>
          {status}
        </Text>
      </Stack>
      {action}
    </Row>
  );
}
