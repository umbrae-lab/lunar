import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  useDownloads,
  usePlugin,
  useT,
  useTheme,
  type DownloadInfo,
  type IconSpec,
  type RouteProps,
} from '@umbrae-labs/lunar-plugin-sdk';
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

import { coverUrl, parseBookId, Wenku8Client } from './client';
import { readVolumeDownloadSettings, volumeDownloadKey, volumeTitle, type VolumeDownloadParams } from './download';
import type { Wenku8BookDetail, Wenku8Volume } from './models';

/** Book covers are portrait; the detail header keeps the cover next to the metadata. */
const COVER_ASPECT_RATIO = 2 / 3;
const DETAIL_COVER_WIDTH = 104;
const DESCRIPTION_PREVIEW_LIMIT = 88;
/** Matches the host icon button so the idle icon and the running ring share one slot. */
const ACTION_SIZE = 40;
const RING_SIZE = 30;
const DOWNLOAD_ICON: IconSpec = { android: 'arrow_downward', ios: 'arrow.down.circle' };
const RETRY_ICON: IconSpec = { android: 'refresh', ios: 'arrow.clockwise' };

export function BookScreen({ params }: RouteProps) {
  const t = useT();
  const ctx = usePlugin();
  const theme = useTheme();
  const client = useMemo(() => new Wenku8Client(ctx.network), [ctx.network]);
  const id = parseBookId(params.id ?? '');
  const downloads = useDownloads();
  // The newest download of each volume; the queue lists newest first.
  const volumeDownloads = useMemo(() => {
    const byKey = new Map<string, DownloadInfo>();
    for (const download of downloads) if (download.key && !byKey.has(download.key)) byKey.set(download.key, download);
    return byKey;
  }, [downloads]);
  const [detail, setDetail] = useState<Wenku8BookDetail>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [catalogProgress, setCatalogProgress] = useState<{ page: number; pages: number }>();
  const [error, setError] = useState('');

  useEffect(() => {
    setDetail(undefined);
    setCatalogProgress(undefined);
    if (!id) {
      setError(t('search.invalid'));
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void client
      .getBook(id, {
        signal: controller.signal,
        onCatalogProgress: (page, pages) => {
          if (!controller.signal.aborted) setCatalogProgress({ page, pages });
        },
      })
      .then((loaded) => {
        if (!controller.signal.aborted) setDetail(loaded);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
          setCatalogProgress(undefined);
        }
      });
    return () => controller.abort();
  }, [attempt, client, id, t]);

  async function enqueueVolume(volume: Wenku8Volume) {
    if (!detail) return;
    const confirmed = await ctx.ui.confirm({
      title: t('download.confirmTitle'),
      message: t('download.confirmMessage', { count: volume.chapters.length }),
      confirmLabel: t('download.confirm'),
    });
    if (!confirmed) return;
    setError('');
    try {
      await ctx.downloads.enqueue<VolumeDownloadParams>(
        'volume',
        { book: detail.book, volume, settings: readVolumeDownloadSettings(ctx.settings) },
        {
          title: volumeTitle(detail.book, volume),
          coverUrl: detail.book.coverUrl ?? coverUrl(detail.book.id),
          key: volumeDownloadKey(detail.book, volume),
        },
      );
      ctx.ui.toast(t('download.queued'));
    } catch (reason) {
      const message = errorMessage(reason);
      setError(message);
      ctx.ui.toast(`${t('download.failed')}: ${message}`, 'danger');
    }
  }

  if (loading) {
    const hasCatalogProgress = catalogProgress !== undefined && catalogProgress.pages > 0;
    const ratio = hasCatalogProgress ? Math.min(1, Math.max(0, catalogProgress.page / catalogProgress.pages)) : 0;
    return (
      <Stack align="center" justify="center" gap="md" padding="xl" style={{ flex: 1 }}>
        <Spinner size="lg" />
        <Stack align="center" gap="sm" style={{ width: '100%', maxWidth: 220 }}>
          <Text size="sm" tone="muted" align="center">
            {catalogProgress
              ? t('book.catalog', { page: catalogProgress.page, pages: catalogProgress.pages })
              : t('book.loading')}
          </Text>
          {hasCatalogProgress && catalogProgress.pages > 1 ? (
            <Stack
              style={{
                width: '100%',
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
          ) : null}
        </Stack>
      </Stack>
    );
  }

  if (!detail) {
    return (
      <Stack align="center" justify="center" padding="xl" style={{ flex: 1 }}>
        <EmptyState
          icon="info"
          title={t('book.loadFailed')}
          description={error}
          action={{ label: t('feed.retry'), onPress: () => setAttempt((value) => value + 1) }}
        />
      </Stack>
    );
  }

  const book = detail.book;
  return (
    <ScrollArea padding="lg" gap="lg">
      <Row gap="md" align="start">
        <Stack
          style={{
            borderRadius: 8,
            overflow: 'hidden',
            backgroundColor: theme.colors.surfaceSecondary,
            borderWidth: 0.5,
            borderColor: theme.colors.border,
          }}>
          <Image
            source={{ uri: book.coverUrl ?? coverUrl(book.id) }}
            aspectRatio={COVER_ASPECT_RATIO}
            rounded="md"
            accessibilityLabel={book.title}
            style={{ width: DETAIL_COVER_WIDTH }}
          />
        </Stack>
        <Stack gap="xs" style={{ flex: 1 }}>
          <Text size="lg" weight="bold">
            {book.title || t('book.untitled')}
          </Text>
          {book.author ? <Meta icon="edit" text={book.author} /> : null}
          {book.status ? <Meta icon="info" text={book.status} /> : null}
          {book.updatedAt ? <Meta icon="timer" text={t('book.updated', { date: book.updatedAt })} /> : null}
          {book.anime ? <Meta icon="play" text={t('book.anime')} /> : null}
          {book.heat ? <Meta icon="chart" text={t('book.heat', { grade: book.heat })} /> : null}
          {book.risingHeat ? <Meta icon="sparkles" text={t('book.rising', { grade: book.risingHeat })} /> : null}
          {book.category ? <Meta icon="book" text={book.category} /> : null}
        </Stack>
      </Row>
      {book.description ? <Description key={`description-${book.id}`} text={book.description} /> : null}
      {book.tags && book.tags.length > 0 ? (
        <Row wrap gap="xs">
          {book.tags.map((tag) => (
            <Stack
              key={tag}
              style={{
                paddingLeft: 10,
                paddingRight: 10,
                paddingTop: 4,
                paddingBottom: 4,
                borderRadius: 999,
                backgroundColor: theme.colors.surfaceSecondary,
              }}>
              <Text size="xs" tone="muted">
                {tag}
              </Text>
            </Stack>
          ))}
        </Row>
      ) : null}
      {Boolean(error) && (
        <Surface tone="secondary" padding="md">
          <Stack gap="sm">
            <Text tone="danger">{error}</Text>
            <Button variant="ghost" onPress={() => setError('')}>
              {t('state.dismiss')}
            </Button>
          </Stack>
        </Surface>
      )}
      <Divider />
      <Stack gap="sm">
        <Row justify="between" align="center">
          <Text weight="semibold">{t('book.volumes')}</Text>
          {downloads.length > 0 ? (
            <Button variant="ghost" size="sm" onPress={() => ctx.ui.openDownloads()}>
              {t('download.openList')}
            </Button>
          ) : null}
        </Row>
        <Surface tone="secondary" padding="none">
          {detail.volumes.map((volume, index) => (
            <Stack key={`${volume.title}-${index}`}>
              {index > 0 && <Divider />}
              <VolumeRow
                volume={volume}
                download={volumeDownloads.get(volumeDownloadKey(book, volume))}
                onDownload={() => void enqueueVolume(volume)}
              />
            </Stack>
          ))}
        </Surface>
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
  onDownload,
}: {
  readonly volume: Wenku8Volume;
  readonly download: DownloadInfo | undefined;
  readonly onDownload: () => void;
}) {
  const t = useT();
  const ctx = usePlugin();
  const progress = download?.progress;
  let status: string;
  let action: ReactNode;
  if (download && (download.status === 'queued' || download.status === 'running')) {
    if (download.phase === 'importing') {
      status = t('download.packaging');
      action = (
        <Stack align="center" justify="center" style={{ width: ACTION_SIZE, height: ACTION_SIZE }}>
          <Spinner size="sm" />
        </Stack>
      );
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
          accessibilityLabel={`${t('download.pause')} ${volume.title}`}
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
    action = (
      <IconButton
        icon={paused ? 'play' : RETRY_ICON}
        accessibilityLabel={`${paused ? t('download.resume') : t('download.retry')} ${volume.title}`}
        onPress={() => ctx.downloads.resume(download.id)}
      />
    );
  } else {
    status =
      download?.status === 'completed' ? t('download.imported') : t('book.chapters', { count: volume.chapters.length });
    action = (
      <IconButton
        icon={DOWNLOAD_ICON}
        accessibilityLabel={`${t('download.volume')} ${volume.title}`}
        onPress={onDownload}
      />
    );
  }
  return (
    <Row justify="between" align="center" gap="sm" padding="md">
      <Stack gap="xs" style={{ flex: 1 }}>
        <Text weight="medium">{volume.title}</Text>
        <Text size="xs" tone={download?.status === 'failed' ? 'danger' : 'muted'}>
          {status}
        </Text>
      </Stack>
      {action}
    </Row>
  );
}

function Meta({ icon, text }: { readonly icon: IconSpec; readonly text: string }) {
  return (
    <Row gap="xs" align="center">
      <Icon name={icon} size={14} tone="muted" />
      <Text size="sm" tone="muted" style={{ flex: 1 }}>
        {text}
      </Text>
    </Row>
  );
}

function Description({ text }: { readonly text: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const collapsible = text.length > DESCRIPTION_PREVIEW_LIMIT;
  return (
    <Stack gap="xs">
      <Text size="sm" numberOfLines={expanded ? undefined : 4}>
        {text}
      </Text>
      {collapsible && (
        <Row>
          <Button variant="ghost" size="sm" onPress={() => setExpanded(!expanded)}>
            {expanded ? t('book.collapse') : t('book.expand')}
          </Button>
        </Row>
      )}
    </Stack>
  );
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
