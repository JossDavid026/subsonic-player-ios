import { create } from 'zustand/react';

export interface DialogAction {
  label: string;
  detail?: string;
  trailing?: string;
  onPress?: () => void | Promise<void>;
  variant?: 'default' | 'primary' | 'danger' | 'cancel';
}

interface ConfirmDialogState {
  visible: boolean;
  title: string;
  message?: string;
  actions: DialogAction[];
}

interface ActionSheetState {
  visible: boolean;
  title?: string;
  message?: string;
  actions: DialogAction[];
}

interface DialogStore {
  confirmDialog: ConfirmDialogState | null;
  actionSheet: ActionSheetState | null;
  showConfirm: (dialog: Omit<ConfirmDialogState, 'visible'>) => void;
  showMessage: (title: string, message?: string, onClose?: () => void | Promise<void>) => void;
  closeConfirm: () => void;
  showActionSheet: (sheet: Omit<ActionSheetState, 'visible'>) => void;
  closeActionSheet: () => void;
}

export const useDialogStore = create<DialogStore>((set) => ({
  confirmDialog: null,
  actionSheet: null,

  showConfirm: (dialog) => {
    set({
      confirmDialog: {
        visible: true,
        title: dialog.title,
        message: dialog.message,
        actions: dialog.actions,
      },
    });
  },

  showMessage: (title, message, onClose) => {
    set({
      confirmDialog: {
        visible: true,
        title,
        message,
        actions: [
          {
            label: 'OK',
            variant: 'primary',
            onPress: onClose,
          },
        ],
      },
    });
  },

  closeConfirm: () => set({ confirmDialog: null }),

  showActionSheet: (sheet) => {
    set({
      actionSheet: {
        visible: true,
        title: sheet.title,
        message: sheet.message,
        actions: sheet.actions,
      },
    });
  },

  closeActionSheet: () => set({ actionSheet: null }),
}));

export default useDialogStore;
