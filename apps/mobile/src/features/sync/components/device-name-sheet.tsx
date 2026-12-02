import { BottomSheet } from 'heroui-native/bottom-sheet';
import { Button } from 'heroui-native/button';
import { useBottomSheetAwareHandlers } from 'heroui-native/hooks';
import { Input } from 'heroui-native/input';
import { Label } from 'heroui-native/label';
import { TextField } from 'heroui-native/text-field';
import { useState } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTranslation } from '@/i18n';

interface DeviceNameSheetProps {
  readonly isOpen: boolean;
  readonly deviceName: string;
  readonly onSave: (name: string) => void;
  readonly onOpenChange: (isOpen: boolean) => void;
}

/** Bottom sheet editor for the synced device display name. */
export function DeviceNameSheet({ isOpen, deviceName, onSave, onOpenChange }: DeviceNameSheetProps) {
  const insets = useSafeAreaInsets();
  const [openKey, setOpenKey] = useState(0);
  const [wasOpen, setWasOpen] = useState(isOpen);
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) setOpenKey((current) => current + 1);
  }

  return (
    <BottomSheet isOpen={isOpen} onOpenChange={onOpenChange}>
      <BottomSheet.Portal unstable_accessibilityContainerViewIsModal>
        <BottomSheet.Overlay />
        <BottomSheet.Content
          backgroundClassName="rounded-t-3xl bg-background dark:bg-surface"
          bottomInset={insets.bottom}
          contentContainerClassName="gap-4 px-5 pb-6"
          enableOverDrag={false}>
          <DeviceNameForm
            key={openKey}
            autoFocus={isOpen}
            initialName={deviceName}
            onCancel={() => onOpenChange(false)}
            onSave={(name) => {
              onSave(name);
              onOpenChange(false);
            }}
          />
        </BottomSheet.Content>
      </BottomSheet.Portal>
    </BottomSheet>
  );
}

function DeviceNameForm({
  initialName,
  autoFocus,
  onSave,
  onCancel,
}: {
  readonly initialName: string;
  readonly autoFocus: boolean;
  readonly onSave: (name: string) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { onFocus, onBlur } = useBottomSheetAwareHandlers();
  const [draft, setDraft] = useState(initialName);

  const handleConfirm = () => {
    onSave(draft.trim() || 'Lunar');
  };

  return (
    <>
      <BottomSheet.Title className="text-xl text-foreground">{t('sync.deviceName')}</BottomSheet.Title>
      <TextField>
        <Label>{t('sync.deviceNameLabel')}</Label>
        <Input
          autoFocus={autoFocus}
          placeholder="Lunar"
          returnKeyType="done"
          value={draft}
          onBlur={onBlur}
          onChangeText={setDraft}
          onFocus={onFocus}
          onSubmitEditing={handleConfirm}
        />
      </TextField>
      <View className="flex-row gap-3">
        <Button className="flex-1" variant="secondary" onPress={onCancel}>
          <Button.Label>{t('action.cancel')}</Button.Label>
        </Button>
        <Button className="flex-1" variant="primary" onPress={handleConfirm}>
          <Button.Label>{t('action.confirm')}</Button.Label>
        </Button>
      </View>
    </>
  );
}
