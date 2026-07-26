import React, { useEffect, useState, useRef } from 'react';
import { View, Text, StyleSheet, TextInput, ActivityIndicator, Alert, Platform } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { useConfigStore, useThemeStore } from '../../store';
import { useAuthStore } from '../../store/authStore';
import { AnimatedBackground, TVFocusable } from '../../components';
import { Ionicons } from '@expo/vector-icons';
import type { ServerConfig } from '../../types';
import { authApi } from '../../api/auth';
import { TvPairingService } from '../../services/TvPairingService';

type PairingStatus = 'starting' | 'waiting' | 'approved' | 'denied' | 'expired' | 'error';

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Etiqueta que verá el usuario en la lista de dispositivos vinculados. */
function deviceName(): string {
    return Platform.OS === 'android' ? 'Televisión Android' : 'Televisión';
}

const FocusableTextInput = (props: any) => {
    const [isFocused, setIsFocused] = useState(false);
    return (
        <TextInput
            {...props}
            onFocus={(e) => { setIsFocused(true); props.onFocus?.(e); }}
            onBlur={(e) => { setIsFocused(false); props.onBlur?.(e); }}
            style={[
                props.style,
                {
                    borderWidth: 2,
                    borderColor: isFocused ? props.colors.primary : 'transparent',
                    transform: [{ scale: isFocused ? 1.05 : 1 }],
                    elevation: isFocused ? 10 : 0,
                }
            ]}
            placeholderTextColor={props.colors.textSecondary}
        />
    );
};

export const TVConnectScreen = ({ navigation }: any) => {
    const { currentTheme } = useThemeStore();
    const { saveConfig, isLoading } = useConfigStore();
    const loginWithDeviceToken = useAuthStore((state) => state.loginWithDeviceToken);

    const [pairingCode, setPairingCode] = useState<string | null>(null);
    const [pairingStatus, setPairingStatus] = useState<PairingStatus>('starting');
    const [pairingError, setPairingError] = useState<string | null>(null);
    // Los códigos caducan a los 10 minutos; incrementar esto reinicia el efecto
    // y pide uno nuevo sin salir de la pantalla.
    const [pairingAttempt, setPairingAttempt] = useState(0);

    // Manual Login State
    const [url, setUrl] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [useLegacyAuth, setUseLegacyAuth] = useState(false);

    const colors = currentTheme.colors;

    // Un solo flag para el desmontaje: el sondeo es un bucle asíncrono largo y
    // debe dejar de tocar el estado en cuanto la pantalla desaparece.
    const isMountedRef = useRef(true);

    useEffect(() => {
        isMountedRef.current = true;

        /**
         * Flujo device code: la TV pide una solicitud de emparejamiento, muestra
         * el código corto y sondea hasta que un celular con sesión lo apruebe.
         * Nada sensible circula por la red local; el token que llega al final es
         * una sesión propia de esta TV, revocable desde el celular.
         */
        const runPairing = async () => {
            try {
                const start = await authApi.startTvPairing(deviceName());
                if (!isMountedRef.current) return;
                setPairingCode(start.userCode);
                setPairingStatus('waiting');

                const deadline = Date.now() + start.expiresInSeconds * 1000;
                const intervalMs = Math.max(2, start.intervalSeconds) * 1000;

                while (isMountedRef.current && Date.now() < deadline) {
                    await wait(intervalMs);
                    if (!isMountedRef.current) return;

                    const result = await authApi.pollTvPairing(start.deviceCode);
                    if (!isMountedRef.current) return;

                    if (result.status === 'pending') continue;

                    if (result.status === 'approved') {
                        setPairingStatus('approved');
                        // El token sustituye a cualquier envío de contraseña: con
                        // él la TV lee su configuración por HTTPS desde la API.
                        await loginWithDeviceToken(result.token);
                        return;
                    }

                    if (result.status === 'denied') {
                        setPairingStatus('denied');
                        return;
                    }

                    setPairingStatus('expired');
                    return;
                }

                if (isMountedRef.current) setPairingStatus('expired');
            } catch (error: any) {
                if (!isMountedRef.current) return;
                setPairingStatus('error');
                setPairingError('No se pudo contactar con el servicio de vinculación.');
            }
        };

        void runPairing();

        return () => {
            isMountedRef.current = false;
        };
    }, [pairingAttempt]);

    const handleManualSave = async () => {
        if (!url || !username || !password) {
            Alert.alert('Error', 'Por favor completa todos los campos');
            return;
        }

        // La normalización y validación de la URL viven en ServerConfigService,
        // invocado por saveConfig: aquí no se replica ninguna regla.
        const config: ServerConfig = {
            url,
            username,
            password,
            useLegacyAuth,
        };

        const success = await saveConfig(config);

        if (!success) {
            Alert.alert('Error', useConfigStore.getState().error || 'No se pudo conectar al servidor');
        }
    };

    // El QR sólo transporta el código: sin una cuenta que lo apruebe no sirve
    // de nada, así que ya no hay ningún secreto delante de la cámara.
    const qrValue = pairingCode ? TvPairingService.encodeOffer(pairingCode) : '';

    const statusMessage = (): string => {
        switch (pairingStatus) {
            case 'starting': return 'Generando código…';
            case 'waiting': return 'Esperando la aprobación desde el celular…';
            case 'approved': return 'Vinculada. Cargando tu biblioteca…';
            case 'denied': return 'La vinculación se rechazó desde el celular.';
            case 'expired': return 'El código caducó.';
            case 'error': return pairingError || 'No se pudo iniciar la vinculación.';
        }
    };

    const canRetry = pairingStatus === 'expired' || pairingStatus === 'denied' || pairingStatus === 'error';

    return (
        <View style={styles.container}>
            <AnimatedBackground topColor={colors.background} bottomColor={colors.surface} starColor={colors.primary} />
            <View style={[styles.card, { backgroundColor: colors.surface + 'E6' }]}>
                
                {/* Left Side: QR Code */}
                <View style={styles.leftColumn}>
                    <Ionicons name="tv-outline" size={60} color={colors.primary} style={{ marginBottom: 10, alignSelf: 'center' }} />
                    <Text style={[styles.title, { color: colors.text }]}>Vincular Televisión</Text>
                    <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                        Inicia sesión en Subsonic Player en el celular.
                        Ve a Configuración ➔ Dispositivos y escanea el código,
                        o escribe el código de abajo.
                    </Text>

                    <View style={[styles.qrWrapper, { backgroundColor: '#fff', padding: 16 }]}>
                        {qrValue ? (
                            <QRCode value={qrValue} size={150} />
                        ) : (
                            <Text style={{ color: '#000' }}>Generando código…</Text>
                        )}
                    </View>

                    {Boolean(pairingCode) && (
                        <Text style={[styles.pairingCode, { color: colors.primary }]}>
                            {TvPairingService.formatCodeForDisplay(pairingCode!)}
                        </Text>
                    )}

                    <Text
                        style={[
                            styles.ipText,
                            { color: canRetry ? '#ff6b6b' : colors.textSecondary },
                        ]}
                    >
                        {statusMessage()}
                    </Text>

                    {canRetry && (
                        <TVFocusable
                            onPress={() => {
                                setPairingCode(null);
                                setPairingError(null);
                                setPairingStatus('starting');
                                setPairingAttempt((n) => n + 1);
                            }}
                            primaryColor={colors.primary}
                            focusScale={1.1}
                            borderRadius={8}
                            borderWidth={3}
                            style={[styles.retryButton, { borderColor: colors.primary }]}
                        >
                            <Text style={{ color: colors.text, fontWeight: 'bold' }}>Generar código nuevo</Text>
                        </TVFocusable>
                    )}
                </View>

                {/* Vertical Divider */}
                <View style={[styles.divider, { backgroundColor: colors.textSecondary + '40' }]} />

                {/* Right Side: Manual Form */}
                <View style={styles.rightColumn}>
                    <Ionicons name="server-outline" size={50} color={colors.primary} style={{ marginBottom: 10, alignSelf: 'center' }} />
                    <Text style={[styles.title, { color: colors.text }]}>Inicio Manual</Text>

                    <View style={styles.formContainer}>
                        <FocusableTextInput
                            colors={colors}
                            style={[styles.input, { backgroundColor: colors.background, color: colors.text }]}
                            value={url}
                            onChangeText={setUrl}
                            placeholder="URL del Servidor (Ej: https://...)"
                            keyboardType="url"
                            autoCapitalize="none"
                        />
                        <FocusableTextInput
                            colors={colors}
                            style={[styles.input, { backgroundColor: colors.background, color: colors.text }]}
                            value={username}
                            onChangeText={setUsername}
                            placeholder="Usuario"
                            autoCapitalize="none"
                        />
                        <FocusableTextInput
                            colors={colors}
                            style={[styles.input, { backgroundColor: colors.background, color: colors.text }]}
                            value={password}
                            onChangeText={setPassword}
                            placeholder="Contraseña"
                            secureTextEntry={true}
                        />

                        <TVFocusable
                            onPress={handleManualSave}
                            primaryColor={colors.primary}
                            focusScale={1.1}
                            borderRadius={8}
                            borderWidth={3}
                            style={[styles.loginButton, { backgroundColor: colors.primary }]}
                        >
                            {isLoading ? (
                                <ActivityIndicator color="#000" />
                            ) : (
                                <Text style={styles.buttonText}>Conectar</Text>
                            )}
                        </TVFocusable>
                    </View>
                </View>

            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
    },
    card: {
        flexDirection: 'row',
        padding: 40,
        borderRadius: 24,
        alignItems: 'center',
        maxWidth: 900,
        height: 500,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 20 },
        shadowOpacity: 0.5,
        shadowRadius: 30,
        elevation: 10,
    },
    leftColumn: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingRight: 20,
    },
    rightColumn: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingLeft: 20,
    },
    divider: {
        width: 2,
        height: '90%',
        marginHorizontal: 10,
        borderRadius: 1,
    },
    title: {
        fontSize: 26,
        fontWeight: 'bold',
        marginBottom: 8,
        textAlign: 'center',
    },
    subtitle: {
        fontSize: 14,
        textAlign: 'center',
        marginBottom: 16,
        lineHeight: 20,
    },
    qrWrapper: {
        borderRadius: 16,
        marginBottom: 10,
    },
    ipText: {
        fontSize: 14,
        textAlign: 'center',
    },
    pairingCode: {
        fontSize: 32,
        fontWeight: 'bold',
        letterSpacing: 6,
        textAlign: 'center',
        marginBottom: 4,
    },
    retryButton: {
        marginTop: 10,
        paddingVertical: 8,
        paddingHorizontal: 16,
        borderRadius: 8,
        borderWidth: 1,
        alignItems: 'center',
    },
    formContainer: {
        width: '100%',
        paddingHorizontal: 10,
    },
    input: {
        width: '100%',
        padding: 12,
        borderRadius: 8,
        fontSize: 16,
        marginBottom: 10,
    },
    loginButton: {
        padding: 12,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 10,
        width: '100%',
    },
    buttonText: {
        color: '#000',
        fontSize: 18,
        fontWeight: 'bold',
    },
});

export default TVConnectScreen;
