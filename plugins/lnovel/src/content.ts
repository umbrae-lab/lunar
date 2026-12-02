// The whitelist and cleaning rules follow lnovel's MIT-licensed web exporter.
import { parseHTML, type Element, type ElementContent } from '@epubook/xml';

/** The public site origin; every API, cover and proxied image request goes here. */
export const LNOVEL_ORIGIN = 'https://lnovel.animes.garden';
/** Source links inside chapter HTML resolve against the upstream site. */
const SOURCE_SITE = 'https://www.linovelib.com';

const DROPPED_ELEMENTS = new Set([
  'script',
  'style',
  'template',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'form',
  'input',
  'button',
  'link',
  'meta',
  'base',
]);

const ALLOWED_ELEMENTS = new Set([
  'p',
  'div',
  'span',
  'br',
  'hr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'small',
  'sub',
  'sup',
  'blockquote',
  'ul',
  'ol',
  'li',
  'ruby',
  'rt',
  'rp',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'a',
  'img',
]);

const BLOCK_ELEMENTS = /^(p|div|li|h[1-6]|blockquote)$/;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

export interface PreparedContent {
  readonly body: readonly ElementContent[];
  readonly imageRefs: ReadonlyMap<string, readonly Element[]>;
}

export interface PrepareContentOptions {
  readonly includeImages: boolean;
}

/**
 * Rebuilds chapter HTML as a small XHTML tree. The upstream markup is parsed as
 * inert HTML, unsupported tags are dropped or unwrapped, and only the attributes
 * that survive the whitelist are copied into the result.
 */
export function prepareChapterContent(html: string, options: PrepareContentOptions): PreparedContent {
  const imageRefs = new Map<string, Element[]>();
  let omittedImage = false;

  function clean(node: ElementContent): ElementContent[] {
    if (node.type === 'text') {
      return [{ type: 'text', value: node.value.replace(CONTROL_CHARACTERS, '') }];
    }
    if (node.type !== 'element' || DROPPED_ELEMENTS.has(node.name)) return [];
    const children = node.children.flatMap(clean);
    if (node.name === 'center') return [element('div', children, { class: 'center' })];
    if (!ALLOWED_ELEMENTS.has(node.name)) return children;

    const attributes: Element['attributes'] = {};
    if (node.name === 'a' && node.attributes.href) {
      try {
        const url = new URL(String(node.attributes.href), SOURCE_SITE);
        if (url.protocol === 'http:' || url.protocol === 'https:') attributes.href = url.href;
      } catch {
        // Keep the link text without an unusable target.
      }
    }
    if (node.name === 'td' || node.name === 'th') {
      for (const key of ['colspan', 'rowspan']) {
        if (/^[1-9]\d{0,2}$/.test(String(node.attributes[key]))) attributes[key] = String(node.attributes[key]);
      }
    }
    if (node.name === 'img') {
      const source = node.attributes['data-src'] || node.attributes.src;
      if (!options.includeImages) {
        if (typeof source === 'string' && source.trim()) omittedImage = true;
        return [];
      }
      if (typeof source !== 'string' || !source.trim()) {
        throw new Error('章节图片缺少地址，无法生成完整 EPUB。');
      }
      const url = normalizeImageUrl(source);
      const image = element('img', [], { src: url, alt: String(node.attributes.alt ?? '') });
      const references = imageRefs.get(url) ?? [];
      references.push(image);
      imageRefs.set(url, references);
      return [image];
    }
    return [element(node.name, children, attributes)];
  }

  const body = parseHTML(html, { fragment: true }).children.flatMap((node) =>
    node.type === 'doctype' ? [] : clean(node),
  );
  // With images disabled, illustration-only chapters legitimately become empty.
  if (!omittedImage && !hasMeaningfulContent(body)) {
    throw new Error('章节正文为空，无法生成完整 EPUB。');
  }
  return { body, imageRefs };
}

/** Converts the API's HTML description into the plain text EPUB metadata expects. */
export function descriptionToText(html: string): string {
  if (!html) return '';
  const visit = (node: ElementContent): string => {
    if (node.type === 'text') return node.value.replace(/[\t\n\f\r ]+/g, ' ');
    if (node.type !== 'element') return '';
    if (node.name === 'script' || node.name === 'style' || node.name === 'template') return '';
    if (node.name === 'br') return '\n';
    const text = node.children.map(visit).join('');
    return BLOCK_ELEMENTS.test(node.name) ? `\n${text}\n` : text;
  };
  return parseHTML(html, { fragment: true })
    .children.map((node) => (node.type === 'doctype' ? '' : visit(node)))
    .join('')
    .replace(/\u00a0/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Maps image URLs onto the current site's same-origin proxy. Saved API data may
 * contain a previous deployment's host, and older chapters may still point at
 * the upstream image host.
 */
export function normalizeImageUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value.trim(), LNOVEL_ORIGIN);
  } catch {
    throw new Error('图片地址无效，无法生成完整 EPUB。');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('图片地址无效，无法生成完整 EPUB。');
  }
  let pathname = url.pathname;
  if (pathname.startsWith('/bili/files/') || pathname.startsWith('/bili/img3/')) {
    // Already served by lnovel; only the origin is normalised below.
  } else if (pathname.startsWith('/files/') && (url.origin === LNOVEL_ORIGIN || url.hostname === 'www.linovelib.com')) {
    pathname = `/bili${pathname}`;
  } else if (url.hostname === 'img3.readpai.com') {
    pathname = `/bili/img3${pathname}`;
  } else {
    throw new Error('图片地址暂时无法下载，无法生成完整 EPUB。');
  }
  return new URL(`${pathname}${url.search}`, LNOVEL_ORIGIN).href;
}

/** A package file name that the host's import validation and Android accept. */
export function safeFileName(title: string): string {
  const cleaned = title
    .replace(/[<>:"/\\|?*\u0000-\u001F\u007F]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  // Lunar's 200-character limit includes the extension and counts UTF-16 code units.
  const stem = [...cleaned]
    .slice(0, 160)
    .join('')
    .slice(0, 195)
    .replace(/[\uD800-\uDBFF]$/, '');
  return `${stem || 'lnovel'}.epub`;
}

function element(name: string, children: ElementContent[] = [], attributes: Element['attributes'] = {}): Element {
  return { type: 'element', name, attributes, children };
}

function hasMeaningfulContent(nodes: readonly ElementContent[]): boolean {
  return nodes.some((node) => {
    if (node.type === 'text') return node.value.trim().length > 0;
    if (node.type !== 'element') return false;
    return node.name === 'img' || hasMeaningfulContent(node.children);
  });
}
