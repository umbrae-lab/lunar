# Wenku8 for Lunar

Browses the public Wenku8 catalogue, opens a book by ID or book link, and imports individual volumes into the Lunar library as **EPUB 3** packages. Lunar's existing EPUB reader handles reading, bookmarks, annotations, and reading progress.

## Use

1. Enable the plugin and open its **Wenku8** route from plugin management.
2. The page opens on the public home sections — **最近更新**, **新书风云榜**, **今日热榜** and **每周书单** — shown as covers; tap one to open its details.
3. Enter a book ID or paste a Wenku8 book page link, then press **打开**.
4. The detail page opens as its own screen with the cover, author, status, last update, tags, heat grades, description, and the volume list. The host header goes back to the list.
5. Tap a volume’s download icon and confirm. The row shows chapter progress and offers pause, resume, and retry. During EPUB packaging and import, the row shows a spinner.

The plugin registers two routes: `main` for the list and `book` for the detail page. The detail route is declared `hidden`, so it only appears as a navigation target inside the plugin, and it needs the `id` parameter.

The plugin reads publicly available pages. It fetches chapters sequentially with a default interval of 300 ms. Covers and illustrations are optional in plugin settings. Lunar’s download queue continues after you leave the detail page, saves chapter checkpoints for retries, and imports volumes after EPUB creation succeeds.

## EPUB output

Each volume is packed as a self-contained EPUB 3 package:

- `mimetype` (stored first and uncompressed), `META-INF/container.xml`, `OEBPS/content.opf` with `version="3.0"`, `unique-identifier="bookId"` and a required `dcterms:modified` value.
- `OEBPS/nav.xhtml` is the EPUB 3 navigation document (`properties="nav"`, `epub:type="toc"`); `OEBPS/toc.ncx` stays as the legacy fallback referenced by `spine toc="ncx"`.
- Metadata carries `dc:identifier`, `dc:title`, `dc:creator`, `dc:language`, `dc:publisher`, `dc:description`, `dc:source` and one `dc:subject` per book tag.
- The cover is a manifest item with `properties="cover-image"`, which is how both Lunar and Rito locate it.
- Chapters are XHTML5 documents in `OEBPS/text/`, illustrations and the cover in `OEBPS/images/`.

The source fixtures cover chapter collection, image handling, and the input passed to Lunar’s EPUB builder.

## Sources

| Data                 | Endpoint                                          | Notes                                                        |
| -------------------- | ------------------------------------------------- | ------------------------------------------------------------ |
| Home sections        | `/wap/`                                           | Anonymous preview sections: 最近更新, 新书, 今日热榜, 每周书单 |
| Book metadata        | `/book/<id>.htm?charset=utf-8`                    | Status, tags, heat, length, description, cover               |
| Book metadata backup | `/wap/article/articleinfo.php?id=<id>`            | Used when the desktop page is unavailable                     |
| Volume catalogue     | `/wap/article/readbook.php?aid=<id>&page=<n>`     | Paginated; volumes continue across pages                     |
| Chapter text         | `/modules/article/reader.php?aid=&cid=`           | Desktop reader; the only source with illustrations            |
| Chapter text backup  | `/wap/article/readchapter.php?aid=&cid=&psize=`   | Text only; used when the desktop reader is challenged        |
| Images               | `img.wenku8.com`, `pic.wenku8.com`                | Covers are derived from the ID when the page has none        |

`www.wenku8.cc` and `www.wenku8.net` serve the same pages. The client starts on `www.wenku8.cc` and switches to the other mirror for the rest of the session when one stops answering, because a blocked or challenged origin is usually blocked on its own.

## Compatibility and limits

- This version uses the SDK `Image` and `Pressable` primitives and the `hidden` route flag, so it must be installed into an app build from this repository; an older build rejects the manifest and lacks the two components.
- The source's desktop search, ranking and category pages answer anonymous readers with a closure notice, so the plugin reads the WAP home sections and does not offer title search. Open books by ID or link.
- The desktop chapter reader sits behind a bot challenge on some networks. Once it fails, the plugin switches to the WAP reader for the rest of the session; illustration-only chapters are then skipped with a warning instead of importing a placeholder.
- The source can change its HTML, rate limits, availability, or challenge policy. HTTP errors, a challenge page and unavailable public chapters are reported; the plugin does not bypass access controls.
- Imports are limited to 100 MiB by the host. Per-volume import avoids unbounded whole-book tasks.
- Online content belongs to its respective rights holders. Download only content you are entitled to access and do not redistribute it.

## References

Protocol behavior was checked against [Hikari Novel](https://github.com/15dd/hikari_novel_flutter) (MIT) and the product behavior of [Wenku8 Flutter](https://github.com/mikufoxxx/Wenku8_Flutter). No GPL source code from the latter is copied into this plugin; its discovery and detail layouts informed the screen structure only.

## Development

```sh
pnpm --filter @lunar/plugin-wenku8 check
pnpm --filter @lunar/plugin-wenku8 run pack
```

The package is written to `dist/moe.lunar.wenku8-0.3.1.lunar-plugin`.
