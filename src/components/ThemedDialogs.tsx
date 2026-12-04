import React, { useState } from 'react';
import { ActivityIndicator, Modal, StyleSheet, Text, TouchableOpacity, TouchableWithoutFeedback, View } from 'react-native';
import { useDialogStore, type DialogAction } from '../store/dialogStore';
import { useThemeStore } from '../store/themeStore';

async function runAction(
  action: (() => void | Promise<void>) | undefined,
  close: () => void,
  setBusy: (busy: boolean) => void
) {
  try {
    setBusy(true);
    close();
    await action?.();
  } finally {
    setBusy(false);
  }
}

export const ThemedDialogs: React.FC = () => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const confirmDialog = useDialogStore(state => state.confirmDialog);
  const actionSheet = useDialogStore(state => state.actionSheet);
  const closeConfirm = useDialogStore(state => state.closeConfirm);
  const closeActionSheet = useDialogStore(state => state.closeActionSheet);
  const [busy, setBusy] = useState(false);

  const renderAction = (
    action: DialogAction,
    index: number,
    close: () => void
  ) => {
    const isPrimary = action.variant === 'primary';
    const isDanger = action.variant === 'danger';
    const textColor = isDanger
      ? '#ff6b6b'
      : isPrimary
        ? currentTheme.colors.black
        : currentTheme.colors.text;
    const backgroundColor = isPrimary ? currentTheme.colors.primary : currentTheme.colors.background;

    return (
      <TouchableOpacity
        key={`${action.label}-${index}`}
        accessibilityRole="button"
        accessibilityLabel={[action.label, action.detail, action.trailing].filter(Boolean).join(', ')}
        style={[styles.actionButton, { backgroundColor }]}
        disabled={busy}
        onPress={() => runAction(action.onPress, close, setBusy)}
      >
        {action.detail || action.trailing ? (
          <View style={styles.actionRow}>
            <View style={styles.actionDescription}>
              <Text style={[styles.actionText, { color: textColor }]}>{action.label}</Text>
              {action.detail ? <Text style={[styles.actionDetail, { color: currentTheme.colors.textSecondary }]}>{action.detail}</Text> : null}
            </View>
            {action.trailing ? <Text style={[styles.actionDetail, { color: currentTheme.colors.textSecondary }]}>{action.trailing}</Text> : null}
          </View>
        ) : <Text style={[styles.actionText, { color: textColor }]}>{action.label}</Text>}
      </TouchableOpacity>
    );
  };

  return (
    <>
      <Modal visible={!!confirmDialog} transparent animationType="fade" onRequestClose={closeConfirm}>
        <TouchableWithoutFeedback onPress={closeConfirm}>
          <View style={styles.overlay}>
            <TouchableWithoutFeedback>
              <View style={[styles.dialogCard, { backgroundColor: currentTheme.colors.surface }]}>
                <Text style={[styles.dialogTitle, { color: currentTheme.colors.text }]}>{confirmDialog?.title}</Text>
                {confirmDialog?.message ? (
                  <Text style={[styles.dialogMessage, { color: currentTheme.colors.textSecondary }]}>
                    {confirmDialog.message}
                  </Text>
                ) : null}
                <View style={styles.actionsColumn}>
                  {confirmDialog?.actions.map((action, index) => renderAction(action, index, closeConfirm))}
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      <Modal visible={!!actionSheet} transparent animationType="fade" onRequestClose={closeActionSheet}>
        <TouchableWithoutFeedback onPress={closeActionSheet}>
          <View style={styles.sheetOverlay}>
            <TouchableWithoutFeedback>
              <View accessibilityViewIsModal style={[styles.sheetCard, { backgroundColor: currentTheme.colors.surfaceElevated ?? currentTheme.colors.surface }]}>
                {actionSheet?.title ? (
                  <Text accessibilityRole="header" style={[styles.dialogTitle, { color: currentTheme.colors.text }]}>{actionSheet.title}</Text>
                ) : null}
                {actionSheet?.message ? (
                  <Text style={[styles.dialogMessage, { color: currentTheme.colors.textSecondary }]}>
                    {actionSheet.message}
                  </Text>
                ) : null}
                <View style={styles.actionsColumn}>
                  {actionSheet?.actions.map((action, index) => renderAction(action, index, closeActionSheet))}
                </View>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {busy ? (
        <View pointerEvents="none" style={styles.busyOverlay}>
          <ActivityIndicator size="large" color={currentTheme.colors.primary} />
        </View>
      ) : null}
    </>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    padding: 20,
  },
  sheetOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.45)',
    padding: 16,
  },
  dialogCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 20,
    padding: 20,
  },
  sheetCard: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    borderRadius: 20,
    padding: 18,
  },
  dialogTitle: {
    fontSize: 20,
    fontWeight: '700',
  },
  dialogMessage: {
    marginTop: 10,
    fontSize: 15,
    lineHeight: 22,
  },
  actionsColumn: {
    marginTop: 18,
    gap: 10,
  },
  actionButton: {
    minHeight: 48,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  actionDescription: { flex: 1 },
  actionDetail: { fontSize: 12, fontVariant: ['tabular-nums'] },
  actionText: {
    fontSize: 16,
    fontWeight: '700',
  },
  busyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
  },
});

export default ThemedDialogs;
