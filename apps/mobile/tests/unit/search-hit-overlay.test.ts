import { describe, expect, it, vi } from 'vitest';

vi.mock('@shopify/react-native-skia', () => ({ PaintStyle: {}, Skia: {} }));

import type { ReaderHitEntry, ReaderRenderFrame, ReaderSnapshot } from '../../src/reader';
import { createReaderSearchHitOverlayResolver } from '../../src/features/reader/services/search-hit-overlay-service';

const line = (text: string, lineIndex: number, textOffset?: number): ReaderHitEntry => ({
  pageIndex: 0,
  bounds: { x: 10, y: lineIndex * 20, width: 60, height: 18 },
  text,
  textRange: {
    start: { blockIndex: 0, lineIndex, runIndex: 0, charIndex: 0 },
    end: { blockIndex: 0, lineIndex, runIndex: 0, charIndex: text.length },
  },
  sourcePoint: textOffset === undefined ? undefined : { nodePath: [1, 0], textOffset },
});

describe('search hit overlay', () => {
  const snapshot = { revisionId: 3, spreadIndex: 0, position: { locator: { manifestHref: 'a.xhtml' } } } as ReaderSnapshot;
  const mark = {
    revisionId: 3,
    href: 'a.xhtml',
    // The second "灯塔" on the page, starting at source offset 6.
    sourceRange: { start: { nodePath: [1, 0], textOffset: 6 }, end: { nodePath: [1, 0], textOffset: 8 } },
    text: '灯塔',
  };

  it('marks the exact occurrence the result points at', () => {
    const frame = { spreadIndex: 0, hits: [line('灯塔照着海面', 0, 0), line('灯塔熄灭了', 1, 6)] } as ReaderRenderFrame;
    const overlays = createReaderSearchHitOverlayResolver(mark, '#0af')(snapshot, frame);

    expect(overlays).toHaveLength(1);
    expect(overlays[0]).toMatchObject({ revisionId: 3, color: '#0af' });
    // The page's first "灯塔" sits on line 0; the mark lands on line 1.
    expect(overlays[0].bounds.y).toBeGreaterThan(18);
  });

  it('paints nothing on another revision or for a stale range', () => {
    const frame = { spreadIndex: 0, hits: [line('灯塔照着海面', 0, 0), line('海风吹过', 1, 6)] } as ReaderRenderFrame;
    const resolve = createReaderSearchHitOverlayResolver(mark, '#0af');

    expect(resolve(snapshot, frame)).toEqual([]);
    expect(resolve({ ...snapshot, revisionId: 4 }, { ...frame })).toEqual([]);
  });
});
