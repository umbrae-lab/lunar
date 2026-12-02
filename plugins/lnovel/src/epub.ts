// Packaging reuses the same MIT-licensed `@epubook` stack as lnovel's web app.
import { Cover, EpubPublication, Image, StyleSheet, XHTML } from '@epubook/core';
import { bundle } from '@epubook/bundler';
import { XHTMLBuilder, type Element, type ElementContent } from '@epubook/xml';

import type { DownloadedImage, PreparedChapter } from './models';

const CONTENT_PATH = 'OEBPS/content.opf';
const STYLE_PATH = 'styles/style.css';
const STYLE = [
  'body { line-height: 1.7; margin: 5%; }',
  'p { margin: 0.8em 0; text-indent: 2em; }',
  'h1 { font-size: 1.5em; margin-bottom: 1.2em; }',
  'img { max-width: 100%; height: auto; }',
  '.center { text-align: center; }',
  '.cover { text-align: center; }',
  '.cover img { max-height: 95vh; }',
  'table { border-collapse: collapse; }',
  'td, th { border: 1px solid #999; padding: 0.25em 0.5em; }',
].join('\n');

export interface EpubInput {
  readonly title: string;
  readonly description: string;
  readonly creator: string;
  readonly contributors: readonly string[];
  readonly date: string;
  readonly source: string;
  readonly identifier: string;
  readonly chapters: readonly PreparedChapter[];
  readonly images: ReadonlyMap<string, DownloadedImage>;
  readonly imageRefs: ReadonlyMap<string, readonly Element[]>;
  readonly coverUrl?: string;
}

/**
 * Builds one volume with the same `@epubook` toolchain lnovel uses in the
 * browser: an EPUB 3 package document, a navigation document, XHTML chapters
 * and embedded images. There is no server-side EPUB endpoint to download from.
 */
export async function buildVolumeEpub(input: EpubInput): Promise<Uint8Array> {
  if (input.chapters.length === 0) throw new Error('这一卷没有可导入的章节。');

  const title = input.title.trim() || 'lnovel';
  const description = input.description.trim() || title;
  let epub: EpubPublication;
  try {
    epub = createPublication({
      title,
      description,
      language: 'zh-CN',
      creator: { name: input.creator.trim() || '未知', uid: 'creator' },
      contributor: input.contributors
        .map((name) => name.trim())
        .filter((name) => name.length > 0)
        .map((name) => ({ name })),
      date: validDate(input.date),
      lastModified: new Date(),
      source: input.source,
    });
  } catch (error) {
    throw new Error(`无法初始化 EPUB 生成器：${errorMessage(error)}`);
  }

  const rendition = epub.rootfile;
  rendition.setIdentifier(input.identifier, 'book-id');
  rendition.addResource(new StyleSheet(STYLE_PATH, STYLE));

  const paths = new Map<string, string>();
  let imageIndex = 0;
  for (const image of input.images.values()) {
    const isCover = image.url === input.coverUrl;
    const path = isCover ? `images/cover.${image.extension}` : `images/image-${++imageIndex}.${image.extension}`;
    paths.set(image.url, path);
    if (isCover) rendition.setCover(new Cover(path, image.mediaType, image.bytes));
    else rendition.addResource(new Image(path, image.mediaType, image.bytes));
  }
  for (const [url, nodes] of input.imageRefs) {
    const path = paths.get(url);
    if (!path) throw new Error('缺少插图数据，无法生成完整 EPUB。');
    for (const node of nodes) node.attributes.src = path;
  }

  const coverPath = input.coverUrl ? paths.get(input.coverUrl) : undefined;
  if (coverPath) {
    const cover = page('cover.xhtml', '封面', [
      element('div', [element('img', [], { src: coverPath, alt: title })], { class: 'cover' }),
    ]);
    rendition.addResource(cover);
    rendition.spine.push(cover.itemref());
  }

  const documents = input.chapters.map((chapter, index) => {
    const document = page(`chapter-${index + 1}.xhtml`, chapter.title, [
      element('h1', [{ type: 'text', value: chapter.title }]),
      ...chapter.body,
    ]);
    rendition.addResource(document);
    rendition.spine.push(document.itemref());
    return document;
  });

  const navigation = page('nav.xhtml', '目录', [
    element(
      'nav',
      [
        element('h1', [{ type: 'text', value: '目录' }]),
        element(
          'ol',
          documents.map((document, index) =>
            element(
              'li',
              [
                element('a', [{ type: 'text', value: input.chapters[index]!.title }], {
                  href: document.path,
                }),
              ],
              {},
            ),
          ),
        ),
      ],
      { 'epub:type': 'toc' },
    ),
  ]).updateAttrs({ properties: 'nav' });
  rendition.addResource(navigation);

  return bundle(epub);
}

function page(filename: string, title: string, body: readonly ElementContent[]): XHTML {
  const result = new XHTMLBuilder(filename, { title, language: 'zh-CN' })
    .appendStyleSheet(STYLE_PATH)
    .appendBody(...body)
    .build();
  return new XHTML(filename, result.meta, result.content);
}

function element(name: string, children: ElementContent[] = [], attributes: Element['attributes'] = {}): Element {
  return { type: 'element', name, attributes, children };
}

function validDate(value: string): Date {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

type PublicationMetadata = NonNullable<Parameters<typeof EpubPublication.create>[1]>;

function createPublication(metadata: PublicationMetadata): EpubPublication {
  const crypto = globalThis.crypto;
  if (typeof crypto?.randomUUID === 'function') return EpubPublication.create(CONTENT_PATH, metadata);

  // The EPUB's stable volume identifier replaces this placeholder before serialization.
  // Supply it only during the synchronous constructor so the host retains its original Crypto API.
  const randomUUID = () => '00000000-0000-4000-8000-000000000000';
  const target = crypto ?? globalThis;
  const property = crypto ? 'randomUUID' : 'crypto';
  const original = Object.getOwnPropertyDescriptor(target, property);
  Object.defineProperty(target, property, {
    value: crypto ? randomUUID : { randomUUID },
    configurable: original?.configurable ?? true,
  });
  try {
    return EpubPublication.create(CONTENT_PATH, metadata);
  } finally {
    if (original) Object.defineProperty(target, property, original);
    else Reflect.deleteProperty(target, property);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
