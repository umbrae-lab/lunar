# Bili Light Novel for Lunar

Uses the third-party [lnovel](https://lnovel.animes.garden/) aggregation API for the public [BiliNovel](https://www.linovelib.com/) catalog. The plugin shows the weekly ranking, opens a book by its numeric ID or page URL, and imports one volume at a time into the Lunar library as an **EPUB 3** package.

## Use

1. Enable the plugin and open **Bili Light Novel** from plugin management.
2. The home screen shows the public **周点击榜** (weekly visit ranking) with ranks, covers, authors, libraries, status, latest chapter, and a short description, plus a refresh action beside the title. A failed load shows a retry action; a failed refresh keeps the ranking on screen. Tap any card to open the book.
3. To open a book directly, paste its numeric ID or a book or volume link from BiliNovel or lnovel. The plugin uses the number in the link to look up the book through lnovel. The API does not offer title search.
4. The detail screen shows the cover and one icon row each for author, illustrator, imprint, serial status and update date (formatted for the app language), followed by genre tags, the description, and the volume list. Each row ends in a download icon.
5. Tap a volume’s download icon and confirm, or use **全部下载** to queue every volume that is not downloaded yet and resume paused or failed ones. The row shows chapter progress and offers pause, resume, and retry; during EPUB packaging and import it shows a spinner, and an imported volume shows a check that opens Lunar’s downloads page.

The plugin registers two routes: `main` for the ranking and `book` for the detail page. The detail route is declared `hidden`, so it only appears as a navigation target inside the plugin and needs the `id` parameter.

The plugin fetches chapters sequentially with a default interval of 300 ms. Covers and illustrations are optional in plugin settings. Lunar’s download queue continues after you leave the detail page, saves chapter checkpoints for retries, and imports volumes after EPUB creation succeeds.

## Why the plugin still builds EPUBs

lnovel's website does support **下载 EPUB** on every volume, but that button has no server-side download URL. The web app builds the file in the browser from the same JSON API using `@epubook/core`, `@epubook/bundler`, and `@epubook/xml` `0.0.12-beta.4`; the server exposes only book, volume, and chapter JSON (plus RSS). This plugin uses the same `@epubook` toolchain, so it does not hand-write ZIP containers or package documents. The chapter cleaning rules and metadata behavior follow lnovel's web exporter.

The generated package contains:

- `mimetype` stored first and uncompressed, `META-INF/container.xml`, and `OEBPS/content.opf` with `version="3.0"` and a required `dcterms:modified`.
- `OEBPS/nav.xhtml` as the EPUB 3 navigation document (`properties="nav"`, `epub:type="toc"`). Like lnovel, the package does not include a legacy NCX.
- Metadata with `dc:identifier`, `dc:title` (the volume title), `dc:creator`, `dc:language`, `dc:description`, `dc:source`, and one `dc:contributor` per additional author.
- A cover manifest item with `properties="cover-image"`, a `cover.xhtml` spine entry, and embedded cover and illustration files.
- One XHTML document per chapter, with source HTML sanitised to a small tag whitelist and images rewritten to package-relative paths.

The fixture tests inspect the generated EPUB container, package metadata, navigation, chapter markup and embedded illustrations.

`@epubook/core` expects a UUID during construction. On Hermes without `crypto.randomUUID`, the plugin supplies a placeholder during that call and restores the original interface immediately afterward. The saved EPUB always uses its stable volume identifier.

## Sources

| Data            | Endpoint                              | Notes                                                              |
| --------------- | ------------------------------------- | ------------------------------------------------------------------ |
| Weekly ranking  | `/api/bili/top/weekvisit`             | 30 books with rank, cover, author, library, status, latest chapter |
| Book metadata   | `/api/bili/novel/<nid>`               | Authors, labels, description, cover, volume list                   |
| Volume chapters | `/api/bili/novel/<nid>/vol/<vid>`     | Only volumes with `done: true` and a non-empty catalogue are built |
| Chapter content | `/api/bili/novel/<nid>/chapter/<cid>` | HTML fragment with text and image URLs                             |
| Cover and art   | `/bili/files/...`, `/bili/img3/...`   | Same origin; saved URLs are normalised to the current deployment   |

The API scrapes upstream sources on demand. A missing or very old book can take a while to answer, and the service returns HTTP 408 when its own scrape times out.

## Compatibility and limits

- The ranking is the only public listing rendered by lnovel; the plugin does not offer title search. Numeric book IDs and page URLs keep working.
- A volume is downloaded only when the API marks it ready. Otherwise the plugin reports that the volume is not ready instead of importing an incomplete file.
- AVIF images cannot be decoded without a canvas, so an unsupported image aborts that volume rather than embedding a broken reference. JPEG, PNG, GIF, and WebP are embedded.
- The plugin reads only what the source serves anonymously. It does not log in or bypass access controls.
- Imports are limited to 100 MiB by the host. Per-volume import avoids an unbounded whole-book task.
- Online content belongs to its respective rights holders. Download only content you are entitled to access and do not redistribute it.

## Development

```sh
pnpm --filter @lunar/plugin-lnovel check
pnpm --filter @lunar/plugin-lnovel run pack
```

`check` runs TypeScript, the Vitest suite, and `lunar-plugin validate`. `pack` writes `dist/moe.lunar.lnovel-0.2.0.lunar-plugin`.

## References

- [lnovel](https://github.com/yjl9903/lnovel) (MIT): public API, web EPUB flow, chapter sanitisation rules, and metadata layout.
- [epubook](https://github.com/yjl9903/epubook) (MIT): EPUB packaging and XHTML building.
- [EPUBCheck](https://github.com/w3c/epubcheck) 5.3.0 for package validation.
