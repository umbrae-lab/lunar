import { BottomSheetFlatList, BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { BottomSheet } from 'heroui-native/bottom-sheet';
import { Button } from 'heroui-native/button';
import { useThemeColor } from 'heroui-native/hooks';
import { PressableFeedback } from 'heroui-native/pressable-feedback';
import { SearchField } from 'heroui-native/search-field';
import { Spinner } from 'heroui-native/spinner';
import { useToast } from 'heroui-native/toast';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BackHandler, Keyboard, Text, View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { withUniwind } from 'uniwind';

import { Icon, type IconName } from '@/components/ui/icon';
import { useTranslation } from '@/i18n';
import type { ReaderBookSearchHit, ReaderRuntime, ReaderSnapshot } from '@/reader';
import {
  createBookSearchSnippet,
  formatBookSearchSnippet,
  groupBookSearchHits,
  type BookSearchChapterGroup,
  type BookSearchSnippet,
} from '../../domain/book-search-snippet';
import { useDrawerNavigation } from '../../hooks/controls/use-drawer-navigation';
import { useReaderBookSearch } from '../../hooks/controls/use-reader-book-search';
import { useReaderErrorToast } from '../../hooks/session/use-reader-error-toast';
import { getBarInset } from '../navigation/layout';

export const BookSearchQueryLimit = 200;
const BookSearchInput = withUniwind(BottomSheetTextInput);
const ResultPressable = withUniwind(Pressable);

export interface BookSearchRequest {
  readonly bookId: string;
  readonly query: string;
  readonly version: number;
}

/** A result the reader has just opened, with the hit's text as found in the book. */
export interface BookSearchNavigation {
  readonly snapshot: ReaderSnapshot;
  readonly hit: ReaderBookSearchHit;
  readonly text: string;
}

interface BookSearchProps {
  readonly isOpen: boolean;
  readonly request: BookSearchRequest | undefined;
  readonly runtime: ReaderRuntime;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly onResultNavigated?: (result: BookSearchNavigation) => void;
}

export function BookSearch({ isOpen, request, runtime, onOpenChange, onResultNavigated }: BookSearchProps) {
  const { bottom } = useSafeAreaInsets();
  const bottomInset = getBarInset(bottom);
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) Keyboard.dismiss();
      onOpenChange(open);
    },
    [onOpenChange],
  );
  useEffect(() => {
    if (!isOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleOpenChange(false);
      return true;
    });
    return () => subscription.remove();
  }, [handleOpenChange, isOpen]);

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={handleOpenChange}>
      <BottomSheet.Portal disableFullWindowOverlay unstable_accessibilityContainerViewIsModal>
        <BottomSheet.Overlay style={{ bottom: bottomInset }} />
        <BottomSheet.Content
          backgroundClassName="rounded-t-3xl bg-background dark:bg-overlay"
          bottomInset={bottomInset}
          contentContainerClassName="h-full flex-1 p-0!"
          detached
          enableDynamicSizing={false}
          enableOverDrag={false}
          keyboardBehavior="interactive"
          keyboardBlurBehavior="restore"
          enableBlurKeyboardOnGesture
          snapPoints={['62%', '88%']}>
          {request && (
            <BookSearchContent
              key={`${request.bookId}:${request.version}`}
              bookId={request.bookId}
              initialQuery={request.query}
              isOpen={isOpen}
              onOpenChange={handleOpenChange}
              onResultNavigated={onResultNavigated}
              runtime={runtime}
            />
          )}
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  );
}

interface BookSearchContentProps {
  readonly bookId: string;
  readonly initialQuery: string;
  readonly isOpen: boolean;
  readonly runtime: ReaderRuntime;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly onResultNavigated?: (result: BookSearchNavigation) => void;
}

function BookSearchContent({
  bookId,
  initialQuery,
  isOpen,
  runtime,
  onOpenChange,
  onResultNavigated,
}: BookSearchContentProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const muted = useThemeColor('muted');
  const [query, setQuery] = useState(initialQuery);
  const searchText = query.trim();
  const { busy, requestNavigation } = useDrawerNavigation({
    onOpenChange,
    onFailure: () => toast.show({ variant: 'danger', label: t('reader.bookSearchNavigationFailed') }),
  });
  const { report, retry, submit } = useReaderBookSearch(runtime, searchText, isOpen && !busy);
  useReaderErrorToast({ bookId, error: report?.error, label: t('reader.bookSearchFailed') });
  const waiting = Boolean(searchText) && (!report || report.status === 'searching');
  const results = useMemo(() => report?.results ?? [], [report?.results]);
  const groups = useMemo(() => groupBookSearchHits(results), [results]);
  const summary = [
    t('reader.bookSearchMatches', { count: results.length }),
    t('reader.bookSearchChapters', { count: groups.length }),
  ].join(' · ');
  const chapterLabel = (group: BookSearchChapterGroup) =>
    group.chapterTitle || t('reader.bookSearchChapter', { count: group.chapterNumber });
  const open = (hit: ReaderBookSearchHit, snippet: BookSearchSnippet) => {
    Keyboard.dismiss();
    requestNavigation(async () => {
      const before = runtime.getSnapshot();
      if (before.phase !== 'ready' || before.bookId !== bookId) {
        throw new Error('The book changed before search navigation started.');
      }
      const snapshot = await runtime.goToLocator(hit.locator);
      if (snapshot.phase !== 'ready' || snapshot.bookId !== bookId) {
        throw new Error('The book changed before search navigation completed.');
      }
      onResultNavigated?.({ snapshot, hit, text: snippet.match || searchText });
    });
  };

  return (
    <>
      <View className="gap-3 px-5 pb-3">
        <BottomSheet.Title className="text-xl text-foreground">{t('reader.bookSearchTitle')}</BottomSheet.Title>
        <SearchField value={query} onChange={setQuery} isDisabled={busy}>
          <SearchField.Group>
            <SearchField.SearchIcon iconProps={{ color: muted, size: 18 }} />
            <BookSearchInput
              className="min-h-12 flex-1 rounded-xl border border-transparent bg-surface ps-10 pe-11 text-base text-foreground focus:border-accent disabled:opacity-disabled dark:bg-surface-secondary rtl:text-right"
              accessibilityRole="search"
              accessibilityLabel={t('reader.bookSearchField')}
              editable={!busy}
              maxLength={BookSearchQueryLimit}
              onChangeText={setQuery}
              onSubmitEditing={submit}
              placeholder={t('reader.bookSearchField')}
              placeholderTextColorClassName="accent-field-placeholder"
              returnKeyType="search"
              selectionColorClassName="accent-accent"
              value={query}
            />
            <SearchField.ClearButton accessibilityLabel={t('library.clearSearch')} isDisabled={busy} />
          </SearchField.Group>
        </SearchField>
        {searchText !== '' && (
          <View className="min-h-6 flex-row items-center gap-2" accessibilityLiveRegion="polite">
            {waiting && <Spinner size="sm" />}
            {report?.status === 'failed' ? (
              <>
                <Text className="flex-1 text-sm text-danger">{t('reader.bookSearchFailed')}</Text>
                <Button variant="secondary" size="sm" onPress={retry} isDisabled={busy}>
                  <Button.Label>{t('reader.bookSearchRetry')}</Button.Label>
                </Button>
              </>
            ) : (
              <Text className="flex-1 text-sm text-muted">
                {waiting
                  ? [
                      results.length > 0 ? t('reader.bookSearchFound', { count: results.length }) : undefined,
                      report?.totalChapters
                        ? t('reader.bookSearchProgress', { done: report.searchedChapters, total: report.totalChapters })
                        : t('reader.bookSearchPending'),
                    ]
                      .filter(Boolean)
                      .join(' · ')
                  : report?.status === 'truncated'
                    ? t('reader.bookSearchTruncated', { count: results.length })
                    : results.length > 0
                      ? summary
                      : undefined}
              </Text>
            )}
          </View>
        )}
      </View>
      <BottomSheetFlatList<BookSearchChapterGroup>
        data={groups}
        extraData={busy}
        keyExtractor={(group) => group.key}
        contentContainerClassName="gap-5 px-4 pb-6"
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        style={{ flex: 1 }}
        ListEmptyComponent={
          !searchText ? (
            <BookSearchEmpty icon="search" title={t('reader.bookSearchIdle')} />
          ) : report?.status === 'completed' ? (
            <BookSearchEmpty
              icon="info"
              title={t('reader.bookSearchNoResults', { query: report.query })}
              hint={t('reader.bookSearchNoResultsHint')}
            />
          ) : null
        }
        renderItem={({ item: group }) => (
          <View className="gap-2">
            <View className="flex-row items-baseline gap-2 px-1">
              <Text className="flex-1 text-sm font-medium text-foreground" numberOfLines={1}>
                {chapterLabel(group)}
              </Text>
              <Text className="text-xs text-muted">
                {t('reader.bookSearchChapterHits', { count: group.hits.length })}
              </Text>
            </View>
            <View className="overflow-hidden rounded-2xl bg-surface dark:bg-surface-secondary">
              {group.hits.map((hit, index) => (
                <BookSearchResultRow
                  key={index}
                  chapter={chapterLabel(group)}
                  chapterTitle={group.chapterTitle}
                  divided={index > 0}
                  disabled={busy}
                  hit={hit}
                  query={report?.query ?? searchText}
                  onPress={open}
                />
              ))}
            </View>
          </View>
        )}
      />
    </>
  );
}

interface BookSearchResultRowProps {
  readonly chapter: string;
  readonly chapterTitle?: string;
  readonly divided: boolean;
  readonly disabled: boolean;
  readonly hit: ReaderBookSearchHit;
  readonly query: string;
  readonly onPress: (hit: ReaderBookSearchHit, snippet: BookSearchSnippet) => void;
}

function BookSearchResultRow({
  chapter,
  chapterTitle,
  divided,
  disabled,
  hit,
  query,
  onPress,
}: BookSearchResultRowProps) {
  const { t } = useTranslation();
  const snippet = useMemo(
    () => createBookSearchSnippet(hit.context, query, chapterTitle),
    [chapterTitle, hit.context, query],
  );

  return (
    <PressableFeedback
      asChild
      animation={false}
      className={`min-h-14 justify-center px-4 py-3 ${divided ? 'border-t border-border dark:border-surface-tertiary' : ''}`}
      isDisabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={t('reader.bookSearchOpenResult', { chapter, text: formatBookSearchSnippet(snippet) })}
      onPress={() => onPress(hit, snippet)}>
      <ResultPressable cancelable>
        <PressableFeedback.Highlight />
        <Text className="text-base leading-6 text-foreground" numberOfLines={3}>
          {snippet.leadingEllipsis && '…'}
          {snippet.before}
          {snippet.match !== '' && <Text className="font-semibold text-navigation-active">{snippet.match}</Text>}
          {snippet.after}
          {snippet.trailingEllipsis && '…'}
        </Text>
      </ResultPressable>
    </PressableFeedback>
  );
}

function BookSearchEmpty({ icon, title, hint }: { icon: IconName; title: string; hint?: string }) {
  const muted = useThemeColor('muted');
  return (
    <View className="items-center gap-2 px-6 py-10" accessibilityLiveRegion="polite">
      <View className="mb-1 size-12 items-center justify-center rounded-full bg-surface dark:bg-surface-secondary">
        <Icon name={icon} size={22} color={muted} />
      </View>
      <Text className="text-center text-base font-medium text-foreground">{title}</Text>
      {hint && <Text className="text-center text-sm text-muted">{hint}</Text>}
    </View>
  );
}
