import { BottomSheetFlatList, BottomSheetTextInput } from '@gorhom/bottom-sheet';
import { BottomSheet } from 'heroui-native/bottom-sheet';
import { Button } from 'heroui-native/button';
import { SearchField } from 'heroui-native/search-field';
import { Spinner } from 'heroui-native/spinner';
import { useToast } from 'heroui-native/toast';
import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Keyboard, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { withUniwind } from 'uniwind';

import { useTranslation } from '@/i18n';
import type { ReaderBookSearchHit, ReaderRuntime } from '@/reader';
import { useDrawerNavigation } from '../../hooks/controls/use-drawer-navigation';
import { useReaderBookSearch } from '../../hooks/controls/use-reader-book-search';
import { useReaderErrorToast } from '../../hooks/session/use-reader-error-toast';
import { getBarInset } from '../navigation/layout';

export const BookSearchQueryLimit = 200;
const BookSearchInput = withUniwind(BottomSheetTextInput);

interface BookSearchProps {
  readonly bookId: string;
  readonly isOpen: boolean;
  readonly initialQuery: string;
  readonly runtime: ReaderRuntime;
  readonly onOpenChange: (isOpen: boolean) => void;
}

export function BookSearch({ bookId, isOpen, initialQuery, runtime, onOpenChange }: BookSearchProps) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { bottom } = useSafeAreaInsets();
  const bottomInset = getBarInset(bottom);
  const [query, setQuery] = useState(initialQuery);
  const searchText = query.trim();
  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) Keyboard.dismiss();
      onOpenChange(open);
    },
    [onOpenChange],
  );
  const { busy, requestNavigation } = useDrawerNavigation({
    onOpenChange: handleOpenChange,
    onFailure: () => toast.show({ variant: 'danger', label: t('reader.bookSearchNavigationFailed') }),
  });
  const { report, retry } = useReaderBookSearch(runtime, searchText, isOpen && !busy);
  useReaderErrorToast({ bookId, error: report?.error, label: t('reader.bookSearchFailed') });

  useEffect(() => {
    if (!isOpen) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleOpenChange(false);
      return true;
    });
    return () => subscription.remove();
  }, [handleOpenChange, isOpen]);

  const waiting = Boolean(searchText) && (!report || report.status === 'searching');
  const results = report?.results ?? [];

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
          <View className="gap-2 px-5 pb-3">
            <BottomSheet.Title className="text-xl text-foreground">{t('reader.bookSearchTitle')}</BottomSheet.Title>
            <SearchField value={query} onChange={setQuery} isDisabled={busy}>
              <SearchField.Group>
                <BookSearchInput
                  className="min-h-12 flex-1 rounded-xl border border-transparent bg-default px-3 pe-11 text-base text-foreground focus:border-accent disabled:opacity-disabled rtl:text-right"
                  accessibilityRole="search"
                  accessibilityLabel={t('reader.bookSearchField')}
                  editable={!busy}
                  maxLength={BookSearchQueryLimit}
                  onChangeText={setQuery}
                  placeholder={t('reader.bookSearchField')}
                  placeholderTextColorClassName="accent-field-placeholder"
                  returnKeyType="search"
                  selectionColorClassName="accent-accent"
                  value={query}
                />
                <SearchField.ClearButton accessibilityLabel={t('library.clearSearch')} isDisabled={busy} />
              </SearchField.Group>
            </SearchField>
            {waiting && (
              <View className="flex-row items-center gap-2">
                <Spinner size="sm" />
                <Text className="text-sm text-muted">
                  {report?.totalChapters
                    ? t('reader.bookSearchProgress', { done: report.searchedChapters, total: report.totalChapters })
                    : t('reader.bookSearchPending')}
                </Text>
              </View>
            )}
            {report?.status === 'truncated' && (
              <Text className="text-sm text-muted" accessibilityLiveRegion="polite">
                {t('reader.bookSearchTruncated', { count: results.length })}
              </Text>
            )}
            {report?.status === 'failed' && (
              <View className="flex-row items-center justify-between gap-2">
                <Text className="flex-1 text-sm text-danger" accessibilityLiveRegion="polite">
                  {t('reader.bookSearchFailed')}
                </Text>
                <Button variant="secondary" size="sm" onPress={retry} isDisabled={busy}>
                  <Button.Label>{t('reader.bookSearchRetry')}</Button.Label>
                </Button>
              </View>
            )}
          </View>
          <BottomSheetFlatList<ReaderBookSearchHit>
            data={results}
            extraData={busy}
            keyExtractor={(_, index) => String(index)}
            contentContainerClassName="gap-1 px-3"
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={{ flex: 1 }}
            ListEmptyComponent={
              report?.status === 'completed' ? (
                <Text className="px-4 py-8 text-center text-muted" accessibilityLiveRegion="polite">
                  {t('reader.bookSearchNoResults')}
                </Text>
              ) : null
            }
            renderItem={({ item }) => (
              <Button
                variant="ghost"
                className="h-auto min-h-12 justify-start rounded-xl px-3 py-2 dark:bg-transparent"
                isDisabled={busy}
                onPress={() => {
                  Keyboard.dismiss();
                  requestNavigation(async () => {
                    const before = runtime.getSnapshot();
                    if (before.phase !== 'ready' || before.bookId !== bookId) {
                      throw new Error('The book changed before search navigation started.');
                    }
                    const snapshot = await runtime.goToLocator(item.locator);
                    if (snapshot.phase !== 'ready' || snapshot.bookId !== bookId) {
                      throw new Error('The book changed before search navigation completed.');
                    }
                  });
                }}>
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="text-xs font-medium text-muted" numberOfLines={1}>
                    {item.chapterTitle || t('reader.bookSearchChapter', { count: item.chapterNumber })}
                  </Text>
                  <Text className="text-sm leading-5 text-foreground" numberOfLines={3}>
                    {item.context.replace(/\s+/gu, ' ').trim()}
                  </Text>
                </View>
              </Button>
            )}
          />
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  );
}
