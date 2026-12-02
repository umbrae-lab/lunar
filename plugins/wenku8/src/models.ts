export interface Wenku8Book {
  readonly id: string;
  readonly title: string;
  readonly author: string;
  readonly description: string;
  readonly coverUrl?: string;
  /** 文库分类, such as 电击文库. */
  readonly category?: string;
  /** 文章状态: 连载中 or 已完结. */
  readonly status?: string;
  /** 最后更新 date as shown by the source, such as 2026-10-24. */
  readonly updatedAt?: string;
  /** 全文长度 without the trailing 字. */
  readonly lengthChars?: number;
  readonly tags?: readonly string[];
  /** 作品热度 grade, such as S级. */
  readonly heat?: string;
  /** 当前热度上升指数 grade. */
  readonly risingHeat?: string;
  readonly anime?: boolean;
}

/** One book in a home feed section; the grid only needs its identity. */
export interface Wenku8FeedBook {
  readonly id: string;
  readonly title: string;
}

export interface Wenku8FeedSection {
  /** Stable key of the section kind, such as lastupdate. */
  readonly id: string;
  /** The source's own section title. */
  readonly title: string;
  readonly books: readonly Wenku8FeedBook[];
}

export interface Wenku8BookDetail {
  readonly book: Wenku8Book;
  readonly volumes: readonly Wenku8Volume[];
}

export interface Wenku8ChapterRef {
  readonly id: string;
  readonly title: string;
}

export interface Wenku8Volume {
  readonly title: string;
  readonly chapters: readonly Wenku8ChapterRef[];
}

export type Wenku8ContentBlock =
  { readonly type: 'text'; readonly text: string } | { readonly type: 'image'; readonly url: string };

export interface Wenku8ChapterContent {
  readonly blocks: readonly Wenku8ContentBlock[];
  /** The chapter holds only illustrations and the desktop reader was unreachable. */
  readonly illustrationsOnly?: boolean;
}

export interface DownloadedImage {
  readonly url: string;
  readonly bytes: Uint8Array;
  readonly mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  readonly extension: 'jpg' | 'png' | 'gif' | 'webp';
}
