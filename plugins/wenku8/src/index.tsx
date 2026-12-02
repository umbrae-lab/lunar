import { definePlugin } from '@umbrae-labs/lunar-plugin-sdk';

import { BookScreen } from './book-screen';
import { Wenku8Client } from './client';
import { runVolumeDownload, type VolumeDownloadParams } from './download';
import { HomeScreen } from './home-screen';

export default definePlugin({
  activate(ctx) {
    ctx.ui.registerRoute('main', HomeScreen);
    ctx.ui.registerRoute('book', BookScreen);
    // Lunar runs volume downloads in its queue, so they continue after the book page closes.
    ctx.downloads.register<VolumeDownloadParams>('volume', (job) =>
      runVolumeDownload(job, {
        client: new Wenku8Client(ctx.network),
        includeImages: ctx.settings.get<boolean>('includeImages'),
        requestDelayMs: ctx.settings.get<number>('requestDelayMs'),
        buildEpub: (input) => ctx.library.buildEpub(input),
      }),
    );
  },
});
