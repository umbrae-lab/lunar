import type { NetworkAPI } from '@umbrae-labs/lunar-plugin-sdk';
import { describe, expect, it, vi } from 'vitest';

import { askBook } from '../src/ask-book';

function request() {
  return {
    signal: new AbortController().signal,
    baseUrl: 'https://api.example.com/prefix/v1/',
    model: 'example-model',
    passage: '只发送选好的段落',
    question: '这段话是什么意思？',
    onText: vi.fn(),
  };
}

function streaming(chunks: readonly string[], status = 200) {
  return vi.fn<NetworkAPI['stream']>(async (options) => {
    const response = { status, headers: {} };
    options.onResponse?.(response);
    for (const chunk of chunks) options.onText(chunk);
    return response;
  });
}

function data(text: string, index = 0): string {
  return `data: ${JSON.stringify({ choices: [{ index, delta: { content: text } }] })}\n\n`;
}

describe('askBook', () => {
  it('sends only the explicit passage and question using a host-injected credential', async () => {
    const input = request();
    const stream = streaming([data('答复'), 'data: [DONE]\n\n']);
    await askBook({ stream }, input);

    const [options] = stream.mock.calls[0]!;
    expect(options).toMatchObject({
      url: 'https://api.example.com/prefix/v1/chat/completions',
      method: 'POST',
      credential: 'provider',
      signal: input.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    });
    const body = JSON.parse(String(options.body));
    expect(body).toMatchObject({ model: input.model, stream: true });
    expect(body.messages).toHaveLength(2);
    expect(JSON.parse(body.messages[1].content)).toEqual({ passage: input.passage, question: input.question });
    expect(input.onText).toHaveBeenCalledExactlyOnceWith('答复');
  });

  it('reads fragmented SSE lines, CR boundaries, multiline data, and usage frames', async () => {
    const input = { ...request(), baseUrl: 'https://api.example.com/v1/chat/completions' };
    const stream = streaming([
      ': keep-alive\r',
      '\n\r\nda',
      'ta: {"choices":\r',
      'data: [{"index":0,"delta":{"content":"文"}}]}\r\r',
      data('字'),
      data('ignored', 1),
      'data: {"choices":[],"usage":{"total_tokens":20}}\n\n',
      'data: [DONE]\n\n',
      'data: ignored after done\n\n',
    ]);

    await askBook({ stream }, input);
    expect(stream.mock.calls[0]?.[0].url).toBe(input.baseUrl);
    expect(input.onText.mock.calls).toEqual([['文'], ['字']]);
  });

  it('accepts a model finish reason as completion when the provider omits the sentinel', async () => {
    const input = request();
    const stream = streaming([data('answer'), 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n']);
    await expect(askBook({ stream }, input)).resolves.toBeUndefined();
  });

  it('completes after the terminal event while the provider keeps the connection open', async () => {
    const input = request();
    const waitForMoreData = vi.fn(() => new Promise<never>(() => undefined));
    const stream: NetworkAPI['stream'] = async ({ onResponse, onText }) => {
      onResponse?.({ status: 200, headers: {} });
      onText(data('answer'));
      onText('data: [DONE]\n\n');
      return waitForMoreData();
    };
    await expect(askBook({ stream }, input)).resolves.toBeUndefined();
    expect(input.onText).toHaveBeenCalledExactlyOnceWith('answer');
    expect(waitForMoreData).not.toHaveBeenCalled();
  });

  it('preserves earlier deltas when the provider ends before completing', async () => {
    const input = request();
    const stream = streaming([data('partial')]);
    await expect(askBook({ stream }, input)).rejects.toMatchObject({ problem: 'interrupted' });
    expect(input.onText).toHaveBeenCalledExactlyOnceWith('partial');
  });

  it.each([
    [200, 'data: {"error":{"message":"private detail"}}\n\n', 'providerResponse'],
    [200, 'data: [DONE]\n\n', 'noAnswer'],
    [401, 'private response body', 'providerRejected'],
  ])('reports an HTTP %i or invalid response without exposing its body', async (status, chunk, problem) => {
    const input = request();
    const stream = streaming([chunk], status);
    await expect(askBook({ stream }, input)).rejects.toMatchObject({ problem });
    expect(input.onText).not.toHaveBeenCalled();
  });

  it('ignores late chunks after the user stops the request', async () => {
    const abort = new AbortController();
    const input = { ...request(), signal: abort.signal };
    const stream: NetworkAPI['stream'] = async ({ onResponse, onText }) => {
      const response = { status: 200, headers: {} };
      onResponse?.(response);
      onText(data('first'));
      abort.abort();
      onText(data('late'));
      return response;
    };
    await askBook({ stream }, input);
    expect(input.onText).toHaveBeenCalledExactlyOnceWith('first');
  });
});
