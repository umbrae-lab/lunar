import { describe, expect, it, vi } from 'vitest';

import {
  coverUrl,
  normalizeImageUrl,
  parseBookDetail,
  parseBookId,
  parseCatalogPages,
  parseChapter,
  parseFeed,
  parseWapBookDetail,
  parseWapChapter,
  Wenku8Client,
} from '../src/client';

describe('Wenku8 book input', () => {
  it.each([
    ' 3140 ',
    'https://www.wenku8.net/book/3140.htm?charset=utf-8',
    'http://wenku8.cc/wap/article/articleinfo.php?id=3140',
    'www.wenku8.net/book/3140.htm',
    '《书名》https://www.wenku8.net/book/3140.htm）快来看',
    'https://www.wenku8.net/novel/3/3140/index.htm',
    'https://www.wenku8.net/novel/3/3140/123456.htm',
    'https://www.wenku8.net/modules/article/reader.php?aid=3140',
  ])('opens book 3140 from %s', (input) => expect(parseBookId(input)).toBe('3140'));

  it.each([
    '0',
    'title',
    'https://www.wenku8.net.example/book/3140.htm',
    'https://www.wenku8.net/book/0.htm',
    'https://www.wenku8.net:8443/book/3140.htm',
    'https://www.wenku8.net/novel/2/3140/index.htm',
  ])('rejects %s', (input) => expect(parseBookId(input)).toBeUndefined());
});

describe('Wenku8 home feed', () => {
  it('reads the sourced sections in update-first order', () => {
    const html = `<wml><card><p>
      【文库公告】<br />
      [通告]应版权方要求删除部分小说<br />
      【今日热榜】<a href="/wap/article/toplist.php?sort=dayvisit">更多..</a><br/>
      <a href="/wap/article/articleinfo.php?id=1973">欢迎来到实力至上主义的教室</a><br/>
      【最近更新】<a href="/wap/article/toplist.php?sort=lastupdate">更多..</a><br/>
      <a href="/wap/article/articleinfo.php?id=4469">远海事件～佐藤诚为什么要切下头颅？～</a><br/>
      <a href="/wap/article/articleinfo.php?id=2796">魔法★探险家</a><br/>
      【新书风云榜】<a href="/wap/article/toplist.php?sort=postdate">更多..</a><br/>
      <a href="/wap/article/articleinfo.php?id=4404">同班同学的残念系美少女</a><br/>
      【快速导航】<br />
      <a href="/wap/article/toplist.php?sort=allvisit">热度排名</a>
    </p></card></wml>`;
    expect(parseFeed(html)).toEqual([
      {
        id: 'lastupdate',
        title: '最近更新',
        books: [
          { id: '4469', title: '远海事件～佐藤诚为什么要切下头颅？～' },
          { id: '2796', title: '魔法★探险家' },
        ],
      },
      { id: 'postdate', title: '新书风云榜', books: [{ id: '4404', title: '同班同学的残念系美少女' }] },
      { id: 'dayvisit', title: '今日热榜', books: [{ id: '1973', title: '欢迎来到实力至上主义的教室' }] },
    ]);
  });

  it('ignores a page without book sections', () => {
    expect(parseFeed('<wml><card><p>您好!游客</p></card></wml>')).toEqual([]);
  });

  it('keeps a renamed section after the known ones', () => {
    const html = `<wml><card><p>【编辑推荐】<a href="/wap/article/articleinfo.php?id=7">七</a><br/>
      【最近更新】<a href="/wap/article/articleinfo.php?id=8">八</a><br/></p></card></wml>`;
    expect(parseFeed(html).map((section) => [section.id, section.title])).toEqual([
      ['lastupdate', '最近更新'],
      ['编辑推荐', '编辑推荐'],
    ]);
  });
});

describe('Wenku8 book detail', () => {
  const html = `<html><head><title>文学少女 - 野村美月 - Fami通文库 - 轻小说文库</title></head><body>
    <div id="content"><div style="width:99%;margin:auto;">
      <table width="100%"><tr align="center"><td colspan="5">
        <table width="100%"><tr>
          <td width="90%" align="center" valign="middle"><span style="font-size:16px;"><b>文学少女</b>[<a href="/modules/article/uservote.php?id=1">推一下!</a>]</span></td>
        </tr></table></td></tr>
      <tr>
        <td width="19%">文库分类：Fami通文库</td>
        <td width="24%">小说作者：野村美月</td>
        <td width="19%">文章状态：已完结</td>
        <td width="19%">最后更新：2022-02-27</td>
        <td width="19%">全文长度：2015475字</td>
      </tr></table>
      <table width="100%"><tr>
        <td width="20%" align="center" valign="top">
          <img src="http://img.wenku8.com/image/0/1/1s.jpg" border="0" width="168" align="center" />
          <span class="hottext" style="font-size:13px;"><br /><b>本作已动画化(含OVA/剧场版)</b></span>
        </td>
        <td width="48%" valign="top">
          <span class="hottext" style="font-size:13px;"><b>作品Tags：校园 悬疑 青春 恋爱</b></span><br />
          <span class="hottext" style="font-size:13px;"><b>作品热度：S级，当前热度上升指数为：A级</b></span><br /><br />
          <span class="hottext">内容简介：</span><br /><span style="font-size:14px;">一所高中的文艺社只有两位成员。</span><br />
        </td>
      </tr></table>
    </div></div></body></html>`;

  it('parses metadata, tags, heat and the cover', () => {
    expect(parseBookDetail(html, '1')).toEqual({
      id: '1',
      title: '文学少女',
      author: '野村美月',
      description: '一所高中的文艺社只有两位成员。',
      coverUrl: 'https://img.wenku8.com/image/0/1/1s.jpg',
      category: 'Fami通文库',
      status: '已完结',
      updatedAt: '2022-02-27',
      lengthChars: 2015475,
      tags: ['校园', '悬疑', '青春', '恋爱'],
      heat: 'S级',
      risingHeat: 'A级',
      anime: true,
    });
  });

  it('reads a serialised book without an adaptation', () => {
    const book = parseBookDetail(
      `<div id="content"><td width="90%"><b>新书</b></td>
       <td>文库分类：电击文库</td><td>小说作者：星野星野</td>
       <td>文章状态：连载中</td><td>最后更新：2026-10-02</td>
       <td>全文长度：96568字</td>
       <span class="hottext"><b>作品Tags：校园 后宫</b></span>
       <span class="hottext">内容简介：</span><br><span>简介</span></div>`,
      '4412',
    );
    expect(book).toMatchObject({ status: '连载中', updatedAt: '2026-10-02', anime: false, tags: ['校园', '后宫'] });
  });

  it('treats a missing book as empty instead of inventing a title', () => {
    const book = parseBookDetail('<title>出现错误</title><div>错误原因：对不起，该文章不存在！</div>', '99999');
    expect(book.title).toBe('');
  });

  it('falls back to the WAP page metadata', () => {
    const wap = `<card id="articleinfo.php_1" title="文学少女"><p>
      <b>文学少女</b><br/>
      <img src="http://img.wenku8.com/image/0/1/1s.jpg" width="150px" alt="文学少女" /><br/><b>本作已动画化</b><br/>
      作者:<anchor>野村美月<go href="search.php" method="post"><postfield name="searchkey" value="野村美月"/></go></anchor><br/>
      类别:<a href="sortlist.php?class=5" title="链接">Fami通文库</a><br/>
      状态:已完成<br/>
      字数:2015475字<br/>
      更新:22-02-27<br/>
      [作品简介]<br/>
      简介文字<br/>
      <p align="center">(c) 轻小说文库</p></p></card>`;
    expect(parseWapBookDetail(wap, '1')).toMatchObject({
      title: '文学少女',
      author: '野村美月',
      category: 'Fami通文库',
      status: '已完成',
      description: '简介文字',
      lengthChars: 2015475,
      anime: true,
    });
  });
});

describe('Wenku8 catalogue', () => {
  it('continues a volume across catalogue pages', () => {
    const first = `<card><p>〖第一卷 渴望死亡的小丑〗<br/>
      <a href="readchapter.php?aid=1&amp;cid=2">序章</a><br/>
      <a href="readchapter.php?aid=1&amp;cid=3">第一章</a><br/>
      [1/2]</p></card>`;
    const second = `<card><p><a href="readchapter.php?aid=1&amp;cid=4">第二章</a><br/>
      〖第二卷 渴求真爱的幽灵〗<br/>
      <a href="readchapter.php?aid=1&amp;cid=12">序章二</a><br/>
      [2/2]</p></card>`;
    expect(parseCatalogPages([first, second], '1')).toEqual([
      {
        title: '第一卷 渴望死亡的小丑',
        chapters: [
          { id: '2', title: '序章' },
          { id: '3', title: '第一章' },
          { id: '4', title: '第二章' },
        ],
      },
      { title: '第二卷 渴求真爱的幽灵', chapters: [{ id: '12', title: '序章二' }] },
    ]);
  });

  it('accepts the desktop reader chapter links', () => {
    const page = `<td class="vcss">第一卷</td>
      <a href="reader.php?aid=1&amp;cid=2">序章</a>`;
    expect(parseCatalogPages([page], '1')).toEqual([{ title: '第一卷', chapters: [{ id: '2', title: '序章' }] }]);
  });
});

describe('Wenku8 chapter text', () => {
  it('extracts paragraphs and images in source order', () => {
    const html = `<div id="content"><ul id="contentdp">广告</ul>　　第一段<br /><br />
      <img src="/image/0/1/1.jpg" /><div>嵌套内容</div>第二段 &amp; 文字</div>`;
    expect(parseChapter(html).blocks).toEqual([
      { type: 'text', text: '第一段' },
      { type: 'image', url: 'https://pic.wenku8.com/image/0/1/1.jpg' },
      { type: 'text', text: '嵌套内容第二段 & 文字' },
    ]);
  });

  it('keeps the WAP body and drops the navigation around it', () => {
    const page = `<card id="readchapter.php-" title="雀宫快斗"><p>
      <a href="readchapter.php?aid=1&amp;cid=122876" title="链接">上章</a> <a href="readbook.php?aid=1" title="链接">书目</a><br/>
      <anchor>加入书签<go href="addbookcase.php?bid=1&amp;cid=128447" /></anchor>|<a href="bookcase.php?id=1" title="链接">打开书架</a><br/>
      报时:15:52<br/>
      《文学少女》雀宫快斗的——（原标题已失）<br/>
      <a href="readchapter.php?aid=1&amp;cid=128447&amp;page=2" title="下页">下页</a>[1/2]<input name="page" format="*N" size="4" /><anchor title="跳转">跳转<go href="readchapter.php?aid=1&amp;cid=128447" method="post"><postfield name="page" value="$(page)" /></go></anchor><br/>
      &nbsp;&nbsp;&nbsp;&nbsp;第一段<br />
      <br />
      &nbsp;&nbsp;&nbsp;&nbsp;第二段<br/>
      <a href="readchapter.php?aid=1&amp;cid=128447&amp;page=2" title="下页">下页</a>[1/2]<input name="page" format="*N" size="4" /><anchor title="跳转">跳转<go href="readchapter.php?aid=1&amp;cid=128447" method="post"><postfield name="page" value="$(page)" /></go></anchor><br/>
      <a href="readchapter.php?aid=1&amp;cid=122876" title="链接">下章</a> <a href="readbook.php?aid=1" title="链接">书目</a><br/>
      <anchor>加入书签<go href="addbookcase.php?bid=1&amp;cid=128447" /></anchor>|<a href="bookcase.php?id=1" title="链接">打开书架</a><br/>
      <a href="pagesize.php?aid=1&amp;cid=128447" title="设置">设置</a></p></card>`;
    expect(parseWapChapter(page).blocks).toEqual([
      { type: 'text', text: '第一段' },
      { type: 'text', text: '第二段' },
    ]);
  });
});

describe('Wenku8 links and encoding', () => {
  it('derives the portrait cover from the book id', () => {
    expect(coverUrl('4469')).toBe('https://img.wenku8.com/image/4/4469/4469s.jpg');
    expect(coverUrl('1')).toBe('https://img.wenku8.com/image/0/1/1s.jpg');
  });

  it('upgrades image URLs to HTTPS', () => {
    expect(normalizeImageUrl('http://picture.wenku8.com/a.jpg')).toBe('https://picture.wenku8.com/a.jpg');
    expect(normalizeImageUrl('/image/0/1/1.jpg')).toBe('https://pic.wenku8.com/image/0/1/1.jpg');
  });

  it('falls back from the source image mirror to the official image host', async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new Error('mirror unavailable'))
      .mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
        body: '',
        bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
      });
    const client = new Wenku8Client({ request });
    const image = await client.getImage('https://pic.777743.xyz/0/1/24315/209296.jpg');
    expect(image.url).toBe('https://pic.wenku8.com/0/1/24315/209296.jpg');
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        url: 'https://pic.wenku8.com/0/1/24315/209296.jpg',
        responseType: 'bytes',
      }),
    );
  });
});

describe('Wenku8 client requests', () => {
  it('opens a book by id through the detail and WAP catalogue endpoints', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => ({
      status: 200,
      headers: {},
      body: url.includes('/book/')
        ? `<div id="content"><td width="90%"><b>文学少女</b></td><td>小说作者：野村美月</td></div>`
        : `<card><p>〖第一卷〗<br/><a href="readchapter.php?aid=1&amp;cid=2">序章</a><br/>[1/1]</p></card>`,
      bytes: new Uint8Array(),
    }));
    const progress = vi.fn();
    const client = new Wenku8Client({ request } as never);
    const { book, volumes } = await client.getBook('1', { onCatalogProgress: progress });

    expect(book.title).toBe('文学少女');
    expect(volumes).toEqual([{ title: '第一卷', chapters: [{ id: '2', title: '序章' }] }]);
    expect(progress).toHaveBeenCalledWith(1, 1);
    expect(request.mock.calls.map(([value]) => value.url)).toEqual([
      'https://www.wenku8.cc/book/1.htm?charset=utf-8',
      'https://www.wenku8.cc/wap/article/readbook.php?aid=1&page=1',
    ]);
  });

  it('switches to the other mirror when one of them is unreachable', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.startsWith('https://www.wenku8.cc/')) throw new Error('unreachable');
      return {
        status: 200,
        headers: {},
        body: '<wml>【最近更新】<a href="/wap/article/articleinfo.php?id=8">八</a></wml>',
        bytes: new Uint8Array(),
      };
    });
    const client = new Wenku8Client({ request } as never);
    expect(await client.feed()).toMatchObject([{ id: 'lastupdate', books: [{ id: '8', title: '八' }] }]);
    expect(request.mock.calls.map(([value]) => value.url)).toEqual([
      'https://www.wenku8.cc/wap/',
      'https://www.wenku8.net/wap/',
    ]);
  });

  it('reports an unknown book id instead of an empty catalogue', async () => {
    const request = vi.fn(async () => ({
      status: 200,
      headers: {},
      body: '<title>出现错误</title><div>错误原因：对不起，该文章不存在！</div>',
      bytes: new Uint8Array(),
    }));
    const client = new Wenku8Client({ request } as never);
    await expect(client.getBook('99999')).rejects.toThrow('找不到书籍 ID 99999');
  });

  it('loads WAP metadata and catalogue when both desktop mirrors are challenged', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes('/book/')) return textResponse('<title>Just a moment...</title>', 403);
      if (url.includes('articleinfo.php')) return textResponse('<card><p><b>备用书名</b><br/></p></card>');
      return textResponse('<card><p>〖第一卷〗<a href="readchapter.php?aid=1&amp;cid=2">第一章</a>[1/1]</p></card>');
    });
    await expect(new Wenku8Client({ request } as never).getBook('1')).resolves.toMatchObject({
      book: { title: '备用书名' },
      volumes: [{ title: '第一卷', chapters: [{ id: '2', title: '第一章' }] }],
    });
  });

  it('tries the other mirror when the first serves a Welcome placeholder', async () => {
    const request = vi.fn(async ({ url }: { url: string }) =>
      url.includes('.cc/')
        ? textResponse('<html><body><h1>Welcome</h1></body></html>')
        : textResponse('<card>【最近更新】<a href="/wap/article/articleinfo.php?id=8">八</a></card>'),
    );
    await expect(new Wenku8Client({ request } as never).feed()).resolves.toMatchObject([
      { id: 'lastupdate', books: [{ id: '8' }] },
    ]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('rejects a repeated catalogue page instead of returning a duplicate or partial volume', async () => {
    const request = vi.fn(async ({ url }: { url: string }) =>
      url.includes('/book/')
        ? textResponse('<title>书名 - 文库</title>')
        : textResponse('<card><p>〖第一卷〗<a href="readchapter.php?aid=1&amp;cid=2">第一章</a>[1/2]</p></card>'),
    );
    await expect(new Wenku8Client({ request } as never).getBook('1')).rejects.toThrow('目录页数异常');
  });

  it('continues the catalogue across numbered pages', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes('/book/')) return textResponse('<title>书名 - 文库</title>');
      if (url.endsWith('page=1')) {
        return textResponse('<p>〖第一卷〗<a href="readchapter.php?aid=1&amp;cid=2">第一章 [1/8]</a>[1/2]</p>');
      }
      return textResponse('<p><a href="readchapter.php?aid=1&amp;cid=3">第二章</a>[2/2]</p>');
    });
    const client = new Wenku8Client({ request } as never);
    expect((await client.getBook('1')).volumes).toEqual([
      { title: '第一卷', chapters: [{ id: '2', title: '第一章 [1/8]' }, { id: '3', title: '第二章' }] },
    ]);
  });

  it('falls back to the WAP reader when the desktop chapter is challenged', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes('/modules/article/reader.php')) {
        return { status: 403, headers: {}, body: '<title>Just a moment...</title>', bytes: new Uint8Array() };
      }
      if (url.includes('/wap/article/readchapter.php')) {
        return {
          status: 200,
          headers: {},
          body: `<p><anchor>加入书签<go href="x" /></anchor>|<a href="y">书架</a><br/>报时:1<br/>《书》章<br/>
            <a href="readchapter.php?aid=1&amp;cid=2&amp;page=2">下页</a>[1/1]<input /><anchor title="跳转">跳转<go /></anchor><br/>
            正文<br/>
            <a href="readchapter.php?aid=1&amp;cid=2&amp;page=2">下页</a>[1/1]<input /><anchor title="跳转">跳转<go /></anchor><br/>
            <a href="readchapter.php?aid=1&amp;cid=3">下章</a></p>`,
          bytes: new Uint8Array(),
        };
      }
      return { status: 200, headers: {}, body: '', bytes: new Uint8Array() };
    });
    const client = new Wenku8Client({ request } as never);
    expect((await client.getChapter('1', '2')).blocks).toEqual([{ type: 'text', text: '正文' }]);
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({
        url: 'https://www.wenku8.cc/wap/article/readchapter.php?aid=1&cid=2&psize=20000&page=1',
      }),
    );
  });

  it('collects both WAP pages and preserves bracketed numbers in the text', async () => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes('/modules/')) return textResponse('blocked', 403);
      if (url.endsWith('page=1')) return textResponse(wapPage(1, 2, '第一段 [1/99] 后续'));
      return textResponse(wapPage(2, 2, '第二段'));
    });
    await expect(new Wenku8Client({ request } as never).getChapter('1', '2')).resolves.toEqual({
      blocks: [
        { type: 'text', text: '第一段 [1/99] 后续' },
        { type: 'text', text: '第二段' },
      ],
    });
  });

  it.each([
    ['malformed first page', '<html>Unavailable</html>', '', '没有公开正文', 1],
    ['missing second page', wapPage(1, 2, '第一段'), '<html>Unavailable</html>', '章节页数异常', 2],
    ['unbounded pagination', wapPage(1, 100, '第一段'), '', '章节页数异常', 1],
  ] as const)('rejects %s instead of skipping text', async (_scenario, first, second, message, expectedWapRequests) => {
    const request = vi.fn(async ({ url }: { url: string }) => {
      if (url.includes('/modules/')) return textResponse('blocked', 403);
      return textResponse(url.endsWith('page=1') ? first : second);
    });
    await expect(new Wenku8Client({ request } as never).getChapter('1', '2')).rejects.toThrow(message);
    expect(request.mock.calls.filter(([{ url }]) => url.includes('/wap/'))).toHaveLength(expectedWapRequests);
  });

  it('continues to identify the explicit WAP illustration-only notice', async () => {
    const request = vi.fn(async ({ url }: { url: string }) =>
      url.includes('/modules/') ? textResponse('blocked', 403) : textResponse(wapPage(1, 1, '纯图片内容')),
    );
    await expect(new Wenku8Client({ request } as never).getChapter('1', '2')).resolves.toEqual({
      blocks: [],
      illustrationsOnly: true,
    });
  });

  it('rejects HTML with an image header and uses the signature of the fallback response', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const request = vi.fn(async ({ url }: { url: string }) => ({
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
      body: '',
      bytes: url.includes('777743') ? new TextEncoder().encode('<html>Error</html>') : bytes,
    }));
    const client = new Wenku8Client({ request } as never);
    await expect(client.getImage('https://pic.777743.xyz/example')).resolves.toMatchObject({
      url: 'https://pic.wenku8.com/example',
      bytes,
      extension: 'png',
      mediaType: 'image/png',
    });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

function textResponse(body: string, status = 200) {
  return { status, headers: {}, body, bytes: new Uint8Array() };
}

function wapPage(page: number, total: number, body: string): string {
  const navigation = `<a href="readchapter.php?aid=1&amp;cid=2&amp;page=2">翻页</a>[${page}/${total}]<input /><anchor title="跳转">跳转<go /></anchor><br/>`;
  return `<card><p>${navigation}${body}<br/>${navigation}</p></card>`;
}
