import { useCredential, usePlugin, useSetting, useT } from '@umbrae-labs/lunar-plugin-sdk';
import { Button, Row, Stack, Surface, Text, TextField } from '@umbrae-labs/lunar-plugin-sdk/ui';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { askBook, AskBookError, MAX_QUESTION_LENGTH, PROVIDER_CREDENTIAL } from './ask-book';

export function AskBookPanel({ passage }: { readonly passage: string }) {
  const ctx = usePlugin();
  const t = useT();
  const credential = useCredential(PROVIDER_CREDENTIAL);
  const [model] = useSetting<string>('model');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string>();
  const [status, setStatus] = useState<'idle' | 'streaming' | 'stopped'>('idle');
  const active = useRef<AbortController | undefined>(undefined);

  const abort = useCallback(() => {
    const controller = active.current;
    active.current = undefined;
    controller?.abort();
  }, []);

  // Also runs when the drawer closes, the passage changes, or the plugin is disabled.
  useLayoutEffect(() => abort, [abort]);

  function stop() {
    abort();
    setStatus('stopped');
  }

  async function send() {
    const normalizedQuestion = question.trim();
    const normalizedModel = model.trim();
    if (active.current || !normalizedQuestion || !normalizedModel || !credential.baseUrl) return;

    const controller = new AbortController();
    active.current = controller;
    setAnswer('');
    setError(undefined);
    setStatus('streaming');
    try {
      await askBook(ctx.network, {
        passage,
        baseUrl: credential.baseUrl,
        model: normalizedModel,
        question: normalizedQuestion,
        signal: controller.signal,
        onText: (text) => {
          if (active.current === controller) setAnswer((current) => current + text);
        },
      });
    } catch (cause) {
      if (active.current !== controller || isCancellation(cause)) return;
      const message =
        cause instanceof AskBookError
          ? t(`error.${cause.problem}`, cause.status === undefined ? undefined : { status: cause.status })
          : t('error.request');
      setError(message);
      ctx.ui.toast(message, 'danger');
    } finally {
      if (active.current === controller) {
        active.current = undefined;
        setStatus('idle');
      }
    }
  }

  async function configure() {
    try {
      await ctx.credentials.configure(PROVIDER_CREDENTIAL);
    } catch (cause) {
      if (!isCancellation(cause)) ctx.ui.toast(t('error.configure'), 'danger');
    }
  }

  const streaming = status === 'streaming';
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <Text weight="semibold">{t('passage.label')}</Text>
        <Surface tone="secondary" padding="md">
          <Text selectable>{passage}</Text>
        </Surface>
      </Stack>

      {credential.baseUrl ? (
        <Text tone="muted" size="sm">
          {t('provider.destination', { address: credential.baseUrl })}
        </Text>
      ) : (
        <Stack gap="xs" align="start">
          <Text tone="muted" size="sm">
            {t('provider.required')}
          </Text>
          <Button variant="secondary" size="sm" onPress={() => void configure()}>
            {t('provider.configure')}
          </Button>
        </Stack>
      )}

      <TextField
        label={t('question.label')}
        placeholder={t('question.placeholder')}
        value={question}
        disabled={streaming}
        multiline
        onChangeText={(value) => setQuestion(value.slice(0, MAX_QUESTION_LENGTH))}
      />

      <Row gap="sm" wrap>
        {streaming ? (
          <Button variant="secondary" size="sm" icon="stop" onPress={stop}>
            {t('action.stop')}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            icon="sparkles"
            disabled={!question.trim() || !model.trim() || !credential.baseUrl}
            onPress={() => void send()}>
            {t('action.send')}
          </Button>
        )}
      </Row>

      {!model.trim() ? (
        <Text tone="danger" size="sm">
          {t('error.model')}
        </Text>
      ) : null}
      {status === 'stopped' ? (
        <Text tone="muted" size="sm">
          {t('answer.stopped')}
        </Text>
      ) : null}
      {error ? (
        <Text tone="danger" size="sm">
          {error}
        </Text>
      ) : null}
      {streaming || answer ? (
        <Stack gap="xs">
          <Text weight="semibold">{t('answer.label')}</Text>
          <Surface padding="md">
            <Text selectable>{answer || t('answer.waiting')}</Text>
          </Surface>
        </Stack>
      ) : null}
    </Stack>
  );
}

function isCancellation(cause: unknown): boolean {
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'code' in cause &&
    (cause.code === 'CANCELLED' || cause.code === 'GENERATION_ENDED')
  );
}
