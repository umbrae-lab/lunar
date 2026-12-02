import { definePlugin } from '@umbrae-labs/lunar-plugin-sdk';

import { BookScreen } from './book-screen';
import { LnovelClient } from './client';
import { readVolumeDownloadSettings, runVolumeDownload, type VolumeDownloadParams } from './download';
import { HomeScreen } from './home-screen';

export default definePlugin({
  activate(ctx) {
    ctx.ui.registerRoute('main', HomeScreen);
    ctx.ui.registerRoute('book', BookScreen);
    // Lunar runs volume downloads in its queue, so they continue after the book page closes.
    ctx.downloads.register<VolumeDownloadParams>('volume', (job) =>
      runVolumeDownload(job, {
        client: new LnovelClient(ctx.network),
        ...readVolumeDownloadSettings(ctx.settings),
      }),
    );
  },
});
