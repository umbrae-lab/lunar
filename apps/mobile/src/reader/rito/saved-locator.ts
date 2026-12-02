import type { ReaderLocator } from '../contracts';
import type { RitoArtifactRequest, RitoLocator, RitoPublication } from './rito-native';

export function toRitoSavedLocator(locator: ReaderLocator, href: string): RitoArtifactRequest['locator'] {
  const point = locator.sourcePoint ?? locator.sourceRange?.start;
  // Rito rejects a locator containing both a point and a range. Navigation
  // targets the range start; the full range remains in the saved annotation.
  return {
    href,
    anchorId: point ? undefined : locator.anchorId,
    sourcePoint: point ? { nodePath: point.nodePath, textOffset: BigInt(point.textOffset) } : undefined,
    progression: point || locator.anchorId ? undefined : locator.chapterProgress,
  };
}

export function safeTextOffset(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('Rito source text offset exceeds JavaScript safe integer range.');
  return Number(value);
}

export function toReaderLocator(locator: RitoLocator, spine: RitoPublication['spine']): ReaderLocator {
  return {
    spineIdref: spine.find((item) => item.href === locator.href)?.idref ?? locator.href,
    manifestHref: locator.href,
    anchorId: locator.anchorId,
    chapterProgress: locator.progression ?? 0,
    sourcePoint: locator.sourcePoint
      ? { nodePath: locator.sourcePoint.nodePath, textOffset: safeTextOffset(locator.sourcePoint.textOffset) }
      : undefined,
    sourceRange: locator.sourceRange
      ? {
          start: {
            nodePath: locator.sourceRange.start.nodePath,
            textOffset: safeTextOffset(locator.sourceRange.start.textOffset),
          },
          end: {
            nodePath: locator.sourceRange.end.nodePath,
            textOffset: safeTextOffset(locator.sourceRange.end.textOffset),
          },
        }
      : undefined,
  };
}
