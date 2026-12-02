import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  useDownloads,
  usePlugin,
  useT,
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

import { LnovelClient, parseNovelId } from './client';
import { descriptionToText, normalizeImageUrl } from './content';
import { readVolumeDownloadSettings, volumeDownloadKey, volumeTitle, type VolumeDownloadParams } from './download';
import type { LnovelBook, LnovelVolumeSummary } from './models';

const COVER_ASPECT_RATIO = 3 / 4;
const DETAIL_COVER_WIDTH = 104;
const DESCRIPTION_PREVIEW_LIMIT = 120;
const ACTION_SIZE = 40;
const RING_SIZE = 30;
const DOWNLOAD_ICON: IconSpec = { android: 'arrow_downward', ios: 'arrow.down.circle' };
const RETRY_ICON: IconSpec = { android: 'refresh', ios: 'arrow.clockwise' };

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
  const [book, setBook] = useState<LnovelBook>();
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (nid === undefined) {
      setBook(undefined);
      setError(t('search.invalid'));
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setBook(undefined);
    setError('');
    setLoading(true);
    void client
      .getBook(nid, controller.signal)
      .then((loaded) => {
        if (!controller.signal.aborted) setBook(loaded);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(reason));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [attempt, client, nid]);

  async function enqueueVolume(volume: LnovelVolumeSummary) {
    if (!book) return;
    const confirmed = await ctx.ui.confirm({
      title: t('download.confirmTitle'),
      message: t('download.confirmMessage', { title: volume.title }),
      confirmLabel: t('download.confirm'),
    });
    if (!confirmed) return;

    setError('');
    try {
      await ctx.downloads.enqueue<VolumeDownloadParams>(
        'volume',
        { book, summary: volume, settings: readVolumeDownloadSettings(ctx.settings) },
        {
          title: volumeTitle(book, volume),
          coverUrl: safeCoverUrl(volume.cover || book.cover),
          key: volumeDownloadKey(book, volume),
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
    return (
      <ScrollArea padding="md" gap="md">
        <Row gap="sm" align="center">
          <Spinner />
          <Text tone="muted">{t('book.loading')}</Text>
        </Row>
      </ScrollArea>
    );
  }

  if (!book) {
    return (
      <ScrollArea padding="md" gap="md">
        <EmptyState
          icon="info"
          title={t('book.loadFailed')}
          description={error}
          action={
            nid === undefined ? undefined : { label: t('feed.retry'), onPress: () => setAttempt((value) => value + 1) }
          }
        />
      </ScrollArea>
    );
  }

  const author = roleNames(book, 'author');
  const illustrator = roleNames(book, 'illustrator');
  const description = descriptionToText(book.description);

  return (
    <ScrollArea padding="md" gap="lg">
      <Row gap="md" align="start">
        {book.cover ? (
          <Image
            source={{ uri: book.cover }}
            aspectRatio={COVER_ASPECT_RATIO}
            rounded="md"
            accessibilityLabel={book.name}
            style={{ width: DETAIL_COVER_WIDTH }}
          />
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
          {author ? <Meta icon="edit" text={`${t('book.author')}：${author}`} /> : null}
          {illustrator ? <Meta icon="sparkles" text={`${t('book.illustrator')}：${illustrator}`} /> : null}
          {book.updatedAt ? <Meta icon="timer" text={t('book.updated', { date: formatDate(book.updatedAt) })} /> : null}
        </Stack>
      </Row>

      {book.labels.length > 0 ? (
        <Row wrap gap="xs">
          {book.labels.slice(0, 10).map((label) => (
            <Surface key={label} padding="xs" tone="secondary">
              <Text size="xs" tone="muted">
                {label}
              </Text>
            </Surface>
          ))}
        </Row>
      ) : null}

      {description ? <Description key={book.nid} text={description} /> : null}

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
        <Row justify="between" align="center" gap="sm">
          <Row gap="xs" align="center">
            <Text weight="semibold">{t('book.volumes')}</Text>
            <Text size="xs" tone="muted">
              {t('book.volumeCount', { count: book.volumes.length })}
            </Text>
          </Row>
          {downloads.length > 0 ? (
            <Button variant="ghost" size="sm" onPress={() => ctx.ui.openDownloads()}>
              {t('download.openList')}
            </Button>
          ) : null}
        </Row>
        {book.volumes.length === 0 ? (
          <EmptyState icon="book" title={t('book.noVolumes')} />
        ) : (
          <Surface tone="secondary" padding="none">
            {book.volumes.map((volume, index) => (
              <Stack key={volume.vid}>
                {index > 0 && <Divider />}
                <VolumeRow
                  volume={volume}
                  download={volumeDownloads.get(volumeDownloadKey(book, volume))}
                  onDownload={() => void enqueueVolume(volume)}
                />
              </Stack>
            ))}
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
  onDownload,
}: {
  readonly volume: LnovelVolumeSummary;
  readonly download: DownloadInfo | undefined;
  readonly onDownload: () => void;
}) {
  const t = useT();
  const ctx = usePlugin();
  const progress = download?.progress;
  let status: string | undefined;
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
          : progress?.total
            ? [
                t('download.progress', { completed: progress.completed, total: progress.total }),
                progress.label,
              ]
                .filter(Boolean)
                .join(' · ')
            : progress?.label || t('download.preparing');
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
      download?.status === 'completed'
        ? t('download.imported')
        : volume.volume && volume.volume !== volume.title
          ? volume.volume
          : undefined;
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
        {status ? (
          <Text size="xs" tone={download?.status === 'failed' ? 'danger' : 'muted'} numberOfLines={1}>
            {status}
          </Text>
        ) : null}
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
      <Text size="sm" numberOfLines={expanded ? undefined : 6}>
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

function roleNames(book: LnovelBook, position: string): string {
  return book.authors
    .filter((author) => author.position === position)
    .map((author) => author.name.trim())
    .filter(Boolean)
    .join('、');
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return value.slice(0, 10);
  }
}

function safeCoverUrl(value?: string): string | undefined {
  if (!value?.trim()) return undefined;
  try {
    return normalizeImageUrl(value);
  } catch {
    return undefined;
  }
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
