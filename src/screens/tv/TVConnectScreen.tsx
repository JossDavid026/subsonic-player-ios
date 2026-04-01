import React, { useEffect, useState, useRef } from 'react';
import { View, Text, StyleSheet, NativeModules, NativeEventEmitter, TextInput, ActivityIndicator, Alert } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { useConfigStore, useThemeStore } from '../../store';
import { AnimatedBackground, TVFocusable } from '../../components';
import { Ionicons } from '@expo/vector-icons';
import type { ServerConfig } from '../../types';

const { TvAuthModule } = NativeModules;
const authEventEmitter = new NativeEventEmitter(TvAuthModule);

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
    const [ipAddress, setIpAddress] = useState<string>('');

    // Manual Login State
    const [url, setUrl] = useState('');
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [useLegacyAuth, setUseLegacyAuth] = useState(false);

    const colors = currentTheme.colors;

    useEffect(() => {
        // Get local IP
        TvAuthModule.getLocalIpAddress()
            .then((ip: string) => {
                setIpAddress(ip);
                // Start listening on port 4533
                return TvAuthModule.startAuthServer(4533);
            })
            .catch((e: Error) => console.error(e));

        const subscription = authEventEmitter.addListener('onTvAuthCredentialsReceived', async (data: string) => {
            try {
                const creds = JSON.parse(data);
                if (creds.url && creds.username && creds.password) {
                    await saveConfig({
                        url: creds.url,
                        username: creds.username,
                        password: creds.password,
                        useLegacyAuth: creds.useLegacyAuth || false
                    });
                    TvAuthModule.stopAuthServer(); // We don't need it anymore
                }
            } catch (error) {
                console.error("Invalid credentials payload received", error);
            }
        });

        return () => {
            subscription.remove();
            TvAuthModule.stopAuthServer();
        };
    }, []);

    const normalizeUrl = (inputUrl: string): string => {
        let serverUrl = inputUrl.trim();
        serverUrl = serverUrl.replace(/\/+$/, '');
        serverUrl = serverUrl.replace(/\/rest\/?$/, '');
        return serverUrl;
    };

    const handleManualSave = async () => {
        if (!url || !username || !password) {
            Alert.alert('Error', 'Por favor completa todos los campos');
            return;
        }

        const config: ServerConfig = {
            url: normalizeUrl(url),
            username: username.trim(),
            password,
            useLegacyAuth,
        };

        const success = await saveConfig(config);

        if (!success) {
            Alert.alert('Error', 'No se pudo conectar al servidor');
        }
    };

    const qrValue = JSON.stringify({ ip: ipAddress, port: 4533, action: 'subsonic_tv_auth' });

    return (
        <View style={styles.container}>
            <AnimatedBackground topColor={colors.background} bottomColor={colors.surface} starColor={colors.primary} />
            <View style={[styles.card, { backgroundColor: colors.surface + 'E6' }]}>
                
                {/* Left Side: QR Code */}
                <View style={styles.leftColumn}>
                    <Ionicons name="tv-outline" size={60} color={colors.primary} style={{ marginBottom: 10, alignSelf: 'center' }} />
                    <Text style={[styles.title, { color: colors.text }]}>Vincular Televisión</Text>
                    <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                        Abre Subsonic Player en el celular.
                        Ve a Configuración ➔ Dispositivos y escanea el código.
                    </Text>

                    <View style={[styles.qrWrapper, { backgroundColor: '#fff', padding: 16 }]}>
                        {ipAddress ? (
                            <QRCode value={qrValue} size={150} />
                        ) : (
                            <Text style={{ color: '#000' }}>Cargando QR...</Text>
                        )}
                    </View>

                    {Boolean(ipAddress) && (
                        <Text style={[styles.ipText, { color: colors.textSecondary }]}>
                            Esperando conexión {ipAddress}:4533
                        </Text>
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
