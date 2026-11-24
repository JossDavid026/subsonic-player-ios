import React, { useMemo, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { TVFocusContext } from '../../components/TVFocusable';
import { useDialogStore } from '../../store/dialogStore';
import { TVAction, tv, tvStyles } from './TVUI';

const ignoreFocus = () => {};

export function TVDialogs() {
    const confirm = useDialogStore(state => state.confirmDialog);
    const sheet = useDialogStore(state => state.actionSheet);
    const [shown, setShown] = useState(false);
    const dialog = confirm ?? sheet;
    const cancelIndex = dialog?.actions.findIndex(action => action.variant === 'cancel') ?? -1;
    const focus = useMemo(() => ({
        preferred: shown ? `dialog/${Math.max(0, cancelIndex)}` : undefined,
        remember: ignoreFocus,
    }), [shown, cancelIndex]);

    const close = () => {
        setShown(false);
        const store = useDialogStore.getState();
        if (confirm) store.closeConfirm();
        else store.closeActionSheet();
    };

    if (!dialog) return null;
    return <Modal visible transparent onShow={() => setShown(true)} onRequestClose={close}>
        <View style={styles.scrim}>
            <TVFocusContext.Provider value={focus}>
                <View style={styles.dialog} accessibilityViewIsModal>
                    {!!dialog.title && <Text accessibilityRole="header" style={styles.title}>{dialog.title}</Text>}
                    {!!dialog.message && <Text style={tvStyles.body}>{dialog.message}</Text>}
                    <View style={tvStyles.row}>
                        {dialog.actions.map((action, index) => <TVAction key={`${index}/${action.label}`}
                            label={action.label} focusKey={`dialog/${index}`}
                            filled={action.variant === 'primary'} onPress={() => {
                                close();
                                void Promise.resolve().then(action.onPress).catch(() => {
                                    useDialogStore.getState().showMessage('No se pudo completar la operación', 'Inténtalo de nuevo.');
                                });
                            }} />)}
                        {!dialog.actions.length && <TVAction label="Cerrar" focusKey="dialog/0" onPress={close} />}
                    </View>
                </View>
            </TVFocusContext.Provider>
        </View>
    </Modal>;
}

const styles = StyleSheet.create({
    scrim: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 26, backgroundColor: '#000000A6' },
    dialog: { maxWidth: 560, borderRadius: 16, backgroundColor: tv.panel, borderWidth: 1, borderColor: tv.line, padding: 20, gap: 13 },
    title: { color: tv.text, fontFamily: tv.display, fontSize: 29 },
});
