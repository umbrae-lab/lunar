import { useCredential, usePlugin, useSetting, useT, useTheme } from '@umbrae-labs/lunar-plugin-sdk';
import {
  Button,
  Divider,
  Icon,
  Markdown,
  Pressable,
  Row,
  Spinner,
  Stack,
  Surface,
  Text,
  TextField,
} from '@umbrae-labs/lunar-plugin-sdk/ui';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import { askBook, AskBookError, MAX_QUESTION_LENGTH, PROVIDER_CREDENTIAL } from './ask-book';
import { isLongPassage, PASSAGE_PREVIEW_LINES, providerHost } from './presentation';

const COPY_ICON = { android: 'content_copy', ios: 'doc.on.doc' } as const;
// Streamed tokens are batched so long answers do not re-render on every chunk.
const STREAM_FLUSH_MS = 50;

interface Exchange {
  readonly question: string;
  readonly phase: 'answering' | 'done' | 'stopped' | 'error';
  readonly error?: { readonly message: string; readonly problem?: AskBookError['problem'] };
}

export function AskBookPanel({ passage }: { readonly passage: string }) {
  const ctx = usePlugin();
  const t = useT();
  const credential = useCredential(PROVIDER_CREDENTIAL);
  const [model] = useSetting<string>('model');
  const [question, setQuestion] = useState('');
  const [exchange, setExchange] = useState<Exchange>();
  const [answer, setAnswer] = useState('');
  const active = useRef<AbortController | undefined>(undefined);
  const pending = useRef('');
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const flush = useCallback(() => {
    clearTimeout(flushTimer.current);
    flushTimer.current = undefined;
    const text = pending.current;
    pending.current = '';
    if (text) setAnswer((current) => current + text);
  }, []);

  const abort = useCallback(() => {
    const controller = active.current;
    active.current = undefined;
    controller?.abort();
  }, []);

  // Also runs when the drawer closes, the passage changes, or the plugin is disabled.
  useLayoutEffect(
    () => () => {
      abort();
      clearTimeout(flushTimer.current);
    },
    [abort],
  );

  const baseUrl = credential.configured ? credential.baseUrl : undefined;
  const normalizedModel = model.trim();

  async function send(text: string) {
    const normalizedQuestion = text.trim();
    if (active.current || !normalizedQuestion || !normalizedModel || !baseUrl) return;

    const controller = new AbortController();
    active.current = controller;
    pending.current = '';
    setQuestion('');
    setAnswer('');
    setExchange({ question: normalizedQuestion, phase: 'answering' });
    try {
      await askBook(ctx.network, {
        passage,
        baseUrl,
        model: normalizedModel,
        question: normalizedQuestion,
        signal: controller.signal,
        onText: (chunk) => {
          if (active.current !== controller) return;
          pending.current += chunk;
          if (!flushTimer.current) flushTimer.current = setTimeout(flush, STREAM_FLUSH_MS);
        },
      });
      if (active.current !== controller) return;
      flush();
      setExchange({ question: normalizedQuestion, phase: 'done' });
    } catch (cause) {
      if (active.current !== controller) return;
      flush();
      if (isCancellation(cause)) {
        setExchange({ question: normalizedQuestion, phase: 'stopped' });
        return;
      }
      const problem = cause instanceof AskBookError ? cause.problem : undefined;
      const message =
        cause instanceof AskBookError
          ? t(`error.${cause.problem}`, cause.status === undefined ? undefined : { status: cause.status })
          : t('error.request');
      setExchange({ question: normalizedQuestion, phase: 'error', error: { message, problem } });
      ctx.ui.toast(message, 'danger');
    } finally {
      if (active.current === controller) active.current = undefined;
    }
  }

  function stop() {
    if (!exchange) return;
    abort();
    flush();
    setExchange({ question: exchange.question, phase: 'stopped' });
  }

  function askAgain() {
    abort();
    flush();
    setExchange(undefined);
    setAnswer('');
    setQuestion('');
  }

  async function copy() {
    try {
      await ctx.services.clipboard.setText(answer);
      ctx.ui.toast(t('answer.copied'), 'success');
    } catch {
      ctx.ui.toast(t('error.copy'), 'danger');
    }
  }

  async function configure() {
    try {
      await ctx.credentials.configure(PROVIDER_CREDENTIAL);
    } catch (cause) {
      if (!isCancellation(cause)) ctx.ui.toast(t('error.configure'), 'danger');
    }
  }

  const canCopy = ctx.host.capabilities.clipboard !== undefined && answer.length > 0;
  const canSend = Boolean(question.trim() && normalizedModel && baseUrl);

  return (
    <Stack gap="lg">
      <PassageQuote passage={passage} />

      {exchange ? (
        <Stack gap="sm">
          <Surface padding="md">
            <Stack gap="md">
              <Stack gap="xs">
                <Text size="xs" tone="muted" weight="medium">
                  {t('question.label')}
                </Text>
                <Text weight="semibold" selectable>
                  {exchange.question}
                </Text>
              </Stack>
              <Divider />
              <Stack gap="sm">
                <Row gap="xs">
                  <Icon name="sparkles" size={14} tone="accent" />
                  <Text size="xs" tone="muted" weight="medium">
                    {t('answer.label')}
                  </Text>
                </Row>
                {exchange.phase === 'answering' && !answer ? (
                  <Row gap="sm">
                    <Spinner size="sm" />
                    <Text tone="muted" size="sm">
                      {t('answer.waiting')}
                    </Text>
                  </Row>
                ) : null}
                {answer ? (
                  ctx.host.capabilities['ui.markdown'] !== undefined ? (
                    <Markdown>{answer}</Markdown>
                  ) : (
                    <Text selectable>{answer}</Text>
                  )
                ) : null}
                {exchange.phase === 'stopped' ? (
                  <Text tone="muted" size="sm">
                    {t('answer.stopped')}
                  </Text>
                ) : null}
                {exchange.error ? (
                  <Text tone="danger" size="sm">
                    {exchange.error.message}
                  </Text>
                ) : null}
              </Stack>
            </Stack>
          </Surface>

          <Row gap="sm" wrap>
            {exchange.phase === 'answering' ? (
              <Button variant="secondary" size="sm" icon="stop" onPress={stop}>
                {t('action.stop')}
              </Button>
            ) : null}
            {exchange.phase === 'stopped' || exchange.phase === 'error' ? (
              <Button
                variant="primary"
                size="sm"
                disabled={!normalizedModel || !baseUrl}
                onPress={() => void send(exchange.question)}>
                {t('action.retry')}
              </Button>
            ) : null}
            {exchange.error?.problem === 'providerRejected' ? (
              <Button variant="secondary" size="sm" icon="settings" onPress={() => void configure()}>
                {t('provider.configure')}
              </Button>
            ) : null}
            {exchange.phase !== 'answering' && canCopy ? (
              <Button variant="secondary" size="sm" icon={COPY_ICON} onPress={() => void copy()}>
                {t('action.copy')}
              </Button>
            ) : null}
            {exchange.phase !== 'answering' ? (
              <Button variant="ghost" size="sm" icon="edit" onPress={askAgain}>
                {t('action.askAgain')}
              </Button>
            ) : null}
          </Row>
        </Stack>
      ) : baseUrl ? (
        <Stack gap="sm">
          <TextField
            label={t('question.label')}
            placeholder={t('question.placeholder')}
            value={question}
            multiline
            onChangeText={(value) => setQuestion(value.slice(0, MAX_QUESTION_LENGTH))}
            onSubmit={() => void send(question)}
          />
          {!normalizedModel ? (
            <Text tone="danger" size="sm">
              {t('error.model')}
            </Text>
          ) : null}
          <Row gap="md" justify="between">
            <Text tone="muted" size="xs" style={{ flex: 1 }}>
              {t('provider.destination', { host: providerHost(baseUrl) })}
            </Text>
            <Button variant="primary" size="sm" icon="sparkles" disabled={!canSend} onPress={() => void send(question)}>
              {t('action.send')}
            </Button>
          </Row>
        </Stack>
      ) : (
        <Surface padding="lg">
          <Stack gap="md" align="start">
            <Row gap="sm">
              <Icon name="settings" size={18} tone="muted" />
              <Text weight="semibold">{t('setup.title')}</Text>
            </Row>
            <Text tone="muted" size="sm">
              {t('setup.description')}
            </Text>
            <Button variant="primary" size="sm" onPress={() => void configure()}>
              {t('provider.configure')}
            </Button>
          </Stack>
        </Surface>
      )}
    </Stack>
  );
}

function PassageQuote({ passage }: { readonly passage: string }) {
  const t = useT();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const long = isLongPassage(passage);

  return (
    <Surface padding="md">
      <Row gap="md" align="stretch">
        <Stack style={{ width: 3, borderRadius: 2, backgroundColor: theme.colors.accent }} />
        <Stack gap="xs" style={{ flex: 1 }}>
          <Text size="xs" tone="muted" weight="medium">
            {t('passage.label')}
          </Text>
          <Text selectable numberOfLines={long && !expanded ? PASSAGE_PREVIEW_LINES : undefined}>
            {passage}
          </Text>
          {long ? (
            <Pressable
              accessibilityLabel={t(expanded ? 'passage.collapseLabel' : 'passage.expandLabel')}
              style={{ alignSelf: 'flex-start', paddingVertical: 6, paddingRight: 12 }}
              onPress={() => setExpanded((value) => !value)}>
              <Text size="sm" tone="accent" weight="medium">
                {t(expanded ? 'passage.collapse' : 'passage.expand')}
              </Text>
            </Pressable>
          ) : null}
        </Stack>
      </Row>
    </Surface>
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
