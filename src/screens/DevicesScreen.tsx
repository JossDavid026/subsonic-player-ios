import React, { useState, useEffect, useCallback } from 'react';
import {
    View,
    Text,
    StyleSheet,
    TouchableOpacity,
    Alert,
    ScrollView,
    ActivityIndicator,
    TextInput,
} from 'react-native';
import { CameraView, Camera } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore } from '../store';
import { useAuthStore } from '../store/authStore';
import { authApi, type DeviceSession } from '../api/auth';
import { TvPairingService, TV_PAIRING_CODE_LENGTH } from '../services/TvPairingService';

export const DevicesScreen = ({ navigation }: any) => {
    const [hasPermission, setHasPermission] = useState<boolean | null>(null);
    const [scanning, setScanning] = useState(false);
    const [busy, setBusy] = useState(false);
    const [manualCode, setManualCode] = useState('');
    const [sessions, setSessions] = useState<DeviceSession[]>([]);
    const [loadingSessions, setLoadingSessions] = useState(true);

    const token = useAuthStore((state) => state.token);
    const { currentTheme } = useThemeStore();
    const colors = currentTheme.colors;

    const refreshSessions = useCallback(async () => {
        if (!token) {
            setSessions([]);
            setLoadingSessions(false);
            return;
        }
        try {
            const { sessions: list } = await authApi.listSessions(token);
            setSessions(list);
        } catch {
            // Una lista que no carga no debe bloquear la vinculación.
        } finally {
            setLoadingSessions(false);
        }
    }, [token]);

    useEffect(() => {
        void refreshSessions();
    }, [refreshSessions]);

    useEffect(() => {
        if (!scanning) return;
        Camera.requestCameraPermissionsAsync()
            .then(({ status }) => setHasPermission(status === 'granted'))
            .catch(() => setHasPermission(false));
    }, [scanning]);

    /**
     * La aprobación viaja por HTTPS contra la API de la cuenta. El código no es
     * un secreto ni indica un destino: sin esta sesión autenticada no autoriza
     * nada, así que un QR manipulado no puede desviar credenciales.
     */
    const approve = async (code: string) => {
        if (!token) {
            Alert.alert(
                'Inicia sesión',
                'Para vincular una televisión necesitas haber iniciado sesión con tu cuenta.'
            );
            return;
        }

        setBusy(true);
        try {
            const { deviceName } = await authApi.approveTvPairing(token, code);
            setManualCode('');
            setScanning(false);
            await refreshSessions();
            Alert.alert(
                'Televisión vinculada',
                `${deviceName || 'La televisión'} ya puede acceder a tu biblioteca. ` +
                'Puedes revocar el acceso desde esta pantalla cuando quieras.'
            );
        } catch (error: any) {
            const message = String(error?.message || '');
            Alert.alert(
                'No se pudo vincular',
                message.includes('404')
                    ? 'Ese código no existe o ya caducó. Genera uno nuevo en la televisión.'
                    : message.includes('429')
                        ? 'Demasiados intentos. Espera unos minutos.'
                        : 'No se pudo completar la vinculación.'
            );
        } finally {
            setBusy(false);
        }
    };

    const handleBarCodeScanned = ({ data }: any) => {
        if (busy) return;
        const { value: code, error } = TvPairingService.parseOffer(data);
        if (!code) {
            Alert.alert('Código QR inválido', error || 'Este código no pertenece a Subsonic TV.');
            return;
        }
        void approve(code);
    };

    const revoke = (session: DeviceSession) => {
        if (!token) return;
        Alert.alert(
            'Revocar acceso',
            `${session.deviceName || 'Este dispositivo'} dejará de poder acceder a tu cuenta y a tu servidor.`,
            [
                { text: 'Cancelar', style: 'cancel' },
                {
                    text: 'Revocar',
                    style: 'destructive',
                    onPress: async () => {
                        try {
                            await authApi.revokeSession(token, session.id);
                            await refreshSessions();
                        } catch {
                            Alert.alert('Error', 'No se pudo revocar el acceso.');
                        }
                    },
                },
            ]
        );
    };

    const renderScanner = () => {
        if (hasPermission === false) {
            return (
                <View style={[styles.scannerFallback, { backgroundColor: colors.surface }]}>
                    <Text style={{ color: colors.text, textAlign: 'center' }}>
                        No tenemos acceso a tu cámara. Habilítalo en los ajustes de Android
                        o escribe el código a mano.
                    </Text>
                </View>
            );
        }
        if (hasPermission === null) {
            return (
                <View style={[styles.scannerFallback, { backgroundColor: colors.surface }]}>
                    <ActivityIndicator color={colors.primary} />
                </View>
            );
        }
        return (
            <View style={styles.cameraContainer}>
                <CameraView
                    onBarcodeScanned={busy ? undefined : handleBarCodeScanned}
                    barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
                    style={StyleSheet.absoluteFillObject}
                />
                <View style={styles.overlay}>
                    <View style={[styles.scanBox, { borderColor: colors.primary }]} />
                    <Text style={styles.scanText}>Apunta al código QR de la televisión</Text>
                </View>
            </View>
        );
    };

    const normalizedManualCode = TvPairingService.normalizeCode(manualCode);

    return (
        <View style={[styles.container, { backgroundColor: colors.background }]}>
            <View style={[styles.header, { backgroundColor: colors.surface }]}>
                <TouchableOpacity onPress={() => navigation.goBack()} style={styles.backButton}>
                    <Ionicons name="arrow-back" size={24} color={colors.text} />
                </TouchableOpacity>
                <Text style={[styles.headerTitle, { color: colors.text }]}>Dispositivos</Text>
            </View>

            <ScrollView contentContainerStyle={styles.content}>
                {!token && (
                    <View style={[styles.notice, { backgroundColor: colors.surface }]}>
                        <Text style={{ color: colors.text }}>
                            Inicia sesión con tu cuenta para vincular una televisión.
                            El modo local no puede autorizar dispositivos.
                        </Text>
                    </View>
                )}

                <Text style={[styles.sectionTitle, { color: colors.text }]}>Vincular una televisión</Text>
                <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>
                    Abre Subsonic Player en la televisión y aprueba el código que muestra.
                    Tu contraseña nunca sale de este dispositivo.
                </Text>

                {scanning ? renderScanner() : (
                    <TouchableOpacity
                        onPress={() => setScanning(true)}
                        disabled={!token}
                        style={[styles.primaryButton, { backgroundColor: colors.primary, opacity: token ? 1 : 0.4 }]}
                    >
                        <Ionicons name="qr-code-outline" size={20} color="#000" />
                        <Text style={styles.primaryButtonText}>Escanear código QR</Text>
                    </TouchableOpacity>
                )}

                <View style={styles.manualRow}>
                    <TextInput
                        value={manualCode}
                        onChangeText={setManualCode}
                        placeholder="O escribe el código"
                        placeholderTextColor={colors.textSecondary}
                        autoCapitalize="characters"
                        autoCorrect={false}
                        maxLength={TV_PAIRING_CODE_LENGTH + 2}
                        editable={Boolean(token) && !busy}
                        style={[styles.codeInput, { backgroundColor: colors.surface, color: colors.text }]}
                    />
                    <TouchableOpacity
                        onPress={() => void approve(normalizedManualCode)}
                        disabled={!token || busy || normalizedManualCode.length !== TV_PAIRING_CODE_LENGTH}
                        style={[
                            styles.secondaryButton,
                            {
                                borderColor: colors.primary,
                                opacity: normalizedManualCode.length === TV_PAIRING_CODE_LENGTH && !busy ? 1 : 0.4,
                            },
                        ]}
                    >
                        {busy
                            ? <ActivityIndicator color={colors.primary} />
                            : <Text style={{ color: colors.primary, fontWeight: 'bold' }}>Aprobar</Text>}
                    </TouchableOpacity>
                </View>

                <Text style={[styles.sectionTitle, { color: colors.text, marginTop: 28 }]}>
                    Dispositivos con acceso
                </Text>

                {loadingSessions ? (
                    <ActivityIndicator color={colors.primary} style={{ marginTop: 16 }} />
                ) : sessions.length === 0 ? (
                    <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>
                        No hay sesiones activas.
                    </Text>
                ) : (
                    sessions.map((session) => (
                        <View key={session.id} style={[styles.sessionRow, { backgroundColor: colors.surface }]}>
                            <Ionicons
                                name={session.deviceKind === 'tv' ? 'tv-outline' : 'phone-portrait-outline'}
                                size={22}
                                color={colors.primary}
                            />
                            <View style={styles.sessionInfo}>
                                <Text style={{ color: colors.text, fontWeight: '600' }}>
                                    {session.deviceName || 'Dispositivo'}
                                    {session.current ? ' (este)' : ''}
                                </Text>
                                <Text style={{ color: colors.textSecondary, fontSize: 12 }}>
                                    {session.lastSeenAt
                                        ? `Última actividad: ${new Date(session.lastSeenAt).toLocaleString()}`
                                        : `Vinculado: ${new Date(session.createdAt).toLocaleDateString()}`}
                                </Text>
                            </View>
                            {!session.current && (
                                <TouchableOpacity onPress={() => revoke(session)} style={styles.revokeButton}>
                                    <Text style={{ color: '#ff6b6b', fontWeight: 'bold' }}>Revocar</Text>
                                </TouchableOpacity>
                            )}
                        </View>
                    ))
                )}
            </ScrollView>
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingTop: 50,
        paddingBottom: 20,
        paddingHorizontal: 20,
    },
    backButton: {
        marginRight: 20,
    },
    headerTitle: {
        fontSize: 22,
        fontWeight: 'bold',
    },
    content: {
        padding: 20,
        paddingBottom: 48,
    },
    notice: {
        padding: 14,
        borderRadius: 12,
        marginBottom: 20,
    },
    sectionTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        marginBottom: 6,
    },
    sectionHint: {
        fontSize: 14,
        marginBottom: 16,
        lineHeight: 20,
    },
    primaryButton: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 14,
        borderRadius: 12,
    },
    primaryButtonText: {
        color: '#000',
        fontSize: 16,
        fontWeight: 'bold',
    },
    cameraContainer: {
        height: 280,
        borderRadius: 12,
        overflow: 'hidden',
    },
    scannerFallback: {
        height: 120,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
    },
    overlay: {
        ...StyleSheet.absoluteFillObject,
        justifyContent: 'center',
        alignItems: 'center',
        backgroundColor: 'rgba(0,0,0,0.4)',
    },
    scanBox: {
        width: 160,
        height: 160,
        borderWidth: 2,
        backgroundColor: 'transparent',
    },
    scanText: {
        color: '#fff',
        fontSize: 14,
        marginTop: 20,
        textAlign: 'center',
        paddingHorizontal: 30,
    },
    manualRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        marginTop: 14,
    },
    codeInput: {
        flex: 1,
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderRadius: 10,
        fontSize: 16,
        letterSpacing: 2,
    },
    secondaryButton: {
        paddingHorizontal: 18,
        paddingVertical: 12,
        borderRadius: 10,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
    },
    sessionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        padding: 14,
        borderRadius: 12,
        marginBottom: 10,
    },
    sessionInfo: {
        flex: 1,
    },
    revokeButton: {
        paddingHorizontal: 10,
        paddingVertical: 6,
    },
});
