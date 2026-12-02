import { useState, type ReactNode } from 'react';
import { useT, useTheme, type IconSpec } from '@umbrae-labs/lunar-plugin-sdk';
import { Button, Heading, Icon, Row, Spinner, Stack, Text } from '@umbrae-labs/lunar-plugin-sdk/ui';

/** Matches the host icon button so trailing actions, spinners and rings share one slot. */
export const ACTION_SIZE = 40;
export const DOWNLOAD_ICON: IconSpec = { android: 'arrow_downward', ios: 'arrow.down.circle' };
export const RETRY_ICON: IconSpec = { android: 'refresh', ios: 'arrow.clockwise' };
export const CHECK_ICON: IconSpec = { android: 'check', ios: 'checkmark.circle' };
const DESCRIPTION_PREVIEW_LIMIT = 80;

/** A section title with its count inline and an optional trailing action on the same line. */
export function SectionHeader({
  title,
  count,
  action,
}: {
  readonly title: string;
  readonly count?: string;
  readonly action?: ReactNode;
}) {
  return (
    <Row justify="between" align="center" gap="sm" style={{ minHeight: ACTION_SIZE }}>
      <Stack style={{ flex: 1 }}>
        <Heading level={3}>
          {title}
          {count ? (
            <Text size="sm" tone="muted">
              {`\u2002${count}`}
            </Text>
          ) : null}
        </Heading>
      </Stack>
      {action}
    </Row>
  );
}

export function LoadingView({ label, children }: { readonly label: string; readonly children?: ReactNode }) {
  return (
    <Stack align="center" justify="center" gap="md" padding="xl">
      <Spinner size="md" />
      <Text size="sm" tone="muted" align="center">
        {label}
      </Text>
      {children}
    </Stack>
  );
}

/** One line of book metadata with its icon; every detail field uses the same row. */
export function Meta({ icon, text }: { readonly icon: IconSpec; readonly text: string }) {
  return (
    <Row gap="xs" align="center">
      <Icon name={icon} size={14} tone="muted" />
      <Text size="sm" tone="muted" style={{ flex: 1 }} numberOfLines={1}>
        {text}
      </Text>
    </Row>
  );
}

/** Genre tags as pills on the component surface, so they stay white on the light page. */
export function TagChips({ tags }: { readonly tags: readonly string[] }) {
  const theme = useTheme();
  if (tags.length === 0) return null;
  return (
    <Row wrap gap="xs">
      {tags.map((tag) => (
        <Stack
          key={tag}
          style={{
            paddingLeft: 10,
            paddingRight: 10,
            paddingTop: 4,
            paddingBottom: 4,
            borderRadius: 999,
            backgroundColor: theme.colors.surface,
            borderWidth: 0.5,
            borderColor: theme.colors.border,
          }}>
          <Text size="xs" tone="muted">
            {tag}
          </Text>
        </Stack>
      ))}
    </Row>
  );
}

export function Description({ text }: { readonly text: string }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const collapsible = text.length > DESCRIPTION_PREVIEW_LIMIT;
  return (
    <Stack gap="xs">
      <Text size="sm" numberOfLines={expanded ? undefined : 4}>
        {text}
      </Text>
      {collapsible && (
        <Row>
          <Button variant="ghost" size="sm" onPress={() => setExpanded(!expanded)}>
            {expanded ? t('book.collapse') : t('book.expand')}
          </Button>
        </Row>
      )}
    </Stack>
  );
}

/** A portrait cover with a hairline edge so white covers stay distinct from the page. */
export function CoverFrame({ children }: { readonly children: ReactNode }) {
  const theme = useTheme();
  return (
    <Stack style={{ borderRadius: 8, overflow: 'hidden', borderWidth: 0.5, borderColor: theme.colors.border }}>
      {children}
    </Stack>
  );
}

export function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}
