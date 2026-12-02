import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useDownloads, usePlugin, useT, type DownloadInfo, type RouteProps } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  Divider,
  EmptyState,
  Icon,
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

import { LnovelClient, parseNovelId } from './client';
import { descriptionToText, normalizeImageUrl } from './content';
import { formatDate, planBulkDownload, splitLabels } from './display';
import { readVolumeDownloadSettings, volumeDownloadKey, volumeTitle, type VolumeDownloadParams } from './download';
import type { LnovelBook, LnovelVolumeSummary } from './models';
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

const COVER_ASPECT_RATIO = 3 / 4;
const DETAIL_COVER_WIDTH = 104;
const RING_SIZE = 30;

type DetailState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly book: LnovelBook }
  | { readonly kind: 'failed'; readonly message: string };

export function BookScreen({ params }: RouteProps) {
  const t = useT();
  const ctx = usePlugin();
  const client = useMemo(() => new LnovelClient(ctx.network), [ctx.network]);
  const nid = parseNovelId(params.id ?? '');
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
    if (nid === undefined) return;
    const controller = new AbortController();
    setState({ kind: 'loading' });
    void client
      .getBook(nid, controller.signal)
      .then((book) => {
        if (!controller.signal.aborted) setState({ kind: 'ready', book });
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setState({ kind: 'failed', message: errorMessage(reason) });
        ctx.ui.toast(t('book.loadFailed'), 'danger');
      });
    return () => controller.abort();
  }, [attempt, client, nid]);

  if (nid === undefined) {
    return (
      <Stack align="center" justify="center" padding="xl" style={{ flex: 1 }}>
        <EmptyState icon="info" title={t('book.invalid')} description={t('search.invalid')} />
      </Stack>
    );
  }

  if (state.kind === 'loading') {
    return (
      <Stack justify="center" style={{ flex: 1 }}>
        <LoadingView label={t('book.loading')} />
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

  const { book } = state;
  const keyOf = (volume: LnovelVolumeSummary) => volumeDownloadKey(book, volume);
  const bulkPlan = planBulkDownload(
    book.volumes.filter((volume) => !pending.has(keyOf(volume))),
    (volume) => volumeDownloads.get(keyOf(volume)),
  );
  const bulkCount = bulkPlan.enqueue.length + bulkPlan.resume.length;
  const author = roleNames(book, 'author');
  const illustrator = roleNames(book, 'illustrator');
  const labels = splitLabels(book.labels);
  const description = descriptionToText(book.description);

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

  async function enqueue(volume: LnovelVolumeSummary) {
    await ctx.downloads.enqueue<VolumeDownloadParams>(
      'volume',
      { book, summary: volume, settings: readVolumeDownloadSettings(ctx.settings) },
      { title: volumeTitle(book, volume), coverUrl: safeCoverUrl(volume.cover || book.cover), key: keyOf(volume) },
    );
  }

  async function downloadVolume(volume: LnovelVolumeSummary) {
    const confirmed = await ctx.ui.confirm({
      title: t('download.confirmTitle'),
      message: t('download.confirmMessage', { title: volume.title }),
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
    const confirmed = await ctx.ui.confirm({
      title: t('download.allConfirmTitle'),
      message: t('download.allConfirmMessage', { volumes: bulkCount }),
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
  } else if (book.volumes.some((volume) => volumeDownloads.has(keyOf(volume)))) {
    volumesAction = (
      <Button variant="ghost" size="sm" onPress={() => ctx.ui.openDownloads()}>
        {t('download.openList')}
      </Button>
    );
  }

  return (
    <ScrollArea padding="lg" gap="lg">
      <Row gap="md" align="start">
        {book.cover ? (
          <CoverFrame>
            <Image
              source={{ uri: book.cover }}
              aspectRatio={COVER_ASPECT_RATIO}
              rounded="md"
              accessibilityLabel={t('book.cover', { title: book.name })}
              style={{ width: DETAIL_COVER_WIDTH }}
            />
          </CoverFrame>
        ) : (
          <Surface
            tone="secondary"
            padding="none"
            style={{
              width: DETAIL_COVER_WIDTH,
              aspectRatio: COVER_ASPECT_RATIO,
              alignItems: 'center',
              justifyContent: 'center',
            }}>
            <Icon name="book" size={28} tone="muted" />
          </Surface>
        )}
        <Stack gap="xs" style={{ flex: 1 }}>
          <Text size="lg" weight="bold">
            {book.name || t('book.untitled')}
          </Text>
          {author ? <Meta icon="edit" text={t('book.author', { name: author })} /> : null}
          {illustrator ? <Meta icon="sparkles" text={t('book.illustrator', { name: illustrator })} /> : null}
          {labels.publisher ? <Meta icon="book" text={labels.publisher} /> : null}
          {labels.status ? <Meta icon="info" text={labels.status} /> : null}
          {book.updatedAt ? (
            <Meta icon="timer" text={t('book.updated', { date: formatDate(book.updatedAt, ctx.i18n.locale) })} />
          ) : null}
        </Stack>
      </Row>

      <TagChips tags={labels.tags.slice(0, 10)} />
      {description ? <Description key={book.nid} text={description} /> : null}

      <Stack gap="sm">
        <SectionHeader
          title={t('book.volumes')}
          count={t('book.volumeCount', { count: book.volumes.length })}
          action={volumesAction}
        />
        {book.volumes.length === 0 ? (
          <EmptyState icon="list" title={t('book.noVolumes')} />
        ) : (
          <Surface padding="none">
            {book.volumes.map((volume, index) => {
              const key = keyOf(volume);
              return (
                <Stack key={volume.vid}>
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
        )}
      </Stack>

      <Text size="xs" tone="muted">
        {t('state.notice')}
      </Text>
    </ScrollArea>
  );
}

/** One volume with the state of its download in Lunar's queue. */
function VolumeRow({
  volume,
  download,
  enqueuing,
  onDownload,
}: {
  readonly volume: LnovelVolumeSummary;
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
  let status: string | undefined;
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
          : progress?.total
            ? [t('download.progress', { completed: progress.completed, total: progress.total }), progress.label]
                .filter(Boolean)
                .join(' · ')
            : progress?.label || t('download.preparing');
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
    // Chapter counts arrive with the volume payload, so the idle row only shows the source label.
    status = volume.volume && volume.volume !== volume.title ? volume.volume : undefined;
    action = (
      <IconButton
        icon={DOWNLOAD_ICON}
        accessibilityLabel={t('download.volumeLabel', { title: volume.title })}
        onPress={onDownload}
      />
    );
  }

  return (
    <Row justify="between" align="center" gap="sm" padding="md">
      <Stack gap="xs" style={{ flex: 1 }}>
        <Text weight="medium">{volume.title}</Text>
        {status ? (
          <Text size="xs" tone={tone} numberOfLines={1}>
            {status}
          </Text>
        ) : null}
      </Stack>
      {action}
    </Row>
  );
}

function roleNames(book: LnovelBook, position: string): string {
  return book.authors
    .filter((author) => author.position === position)
    .map((author) => author.name.trim())
    .filter(Boolean)
    .join('、');
}

function safeCoverUrl(value?: string): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    return normalizeImageUrl(value);
  } catch {
    return undefined;
  }
}
