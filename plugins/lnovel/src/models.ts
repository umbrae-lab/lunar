import type { ElementContent } from '@epubook/xml';

export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
export type ImageExtension = 'jpg' | 'png' | 'gif' | 'webp';

export interface LnovelAuthor {
  readonly name: string;
  readonly position: string;
}

/** One item in the public weekly ranking. */
export interface LnovelTopItem {
  readonly rank?: number;
  readonly nid: number;
  readonly title: string;
  readonly cover?: string;
  readonly author?: string;
  readonly library?: string;
  readonly status?: string;
  readonly updatedAt?: string;
  readonly latestChapter?: string;
  readonly description?: string;
}

export interface LnovelTop {
  readonly title: string;
  readonly items: readonly LnovelTopItem[];
}

/** The book payload served by `/api/bili/novel/<nid>`. */
export interface LnovelBook {
  readonly nid: number;
  readonly name: string;
  readonly authors: readonly LnovelAuthor[];
  readonly labels: readonly string[];
  readonly description: string;
  readonly cover?: string;
  readonly updatedAt: string;
  readonly isDeleted?: boolean;
  readonly volumes: readonly LnovelVolumeSummary[];
}

/** A volume row in the book payload; its chapters are loaded separately. */
export interface LnovelVolumeSummary {
  readonly nid: number;
  readonly vid: number;
  readonly title: string;
  readonly cover: string;
  /** The source's own volume label, empty when the title already names the book. */
  readonly volume: string;
}

export interface LnovelChapterRef {
  readonly nid: number;
  readonly vid: number;
  readonly cid: number;
  readonly title: string;
}

/** The volume payload served by `/api/bili/novel/<nid>/vol/<vid>`. */
export interface LnovelVolume {
  readonly nid: number;
  readonly vid: number;
  readonly name: string;
  readonly authors: readonly LnovelAuthor[];
  readonly labels: readonly string[];
  readonly description: string;
  readonly cover?: string;
  readonly updatedAt: string;
  readonly done: boolean;
  readonly chapters: readonly LnovelChapterRef[];
}

/** The chapter payload served by `/api/bili/novel/<nid>/chapter/<cid>`. */
export interface LnovelChapter {
  readonly nid: number;
  readonly vid?: number;
  readonly cid: number;
  readonly title: string;
  readonly content: string;
}

export interface DownloadedImage {
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly mediaType: ImageMediaType;
  readonly extension: ImageExtension;
}

/** A chapter whose source HTML has already been sanitised for XHTML output. */
export interface PreparedChapter {
  readonly cid: number;
  readonly title: string;
  readonly body: readonly ElementContent[];
}
