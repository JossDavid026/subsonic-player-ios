import React, { useState, type ReactNode } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Switch,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StorageAccessFramework } from 'expo-file-system/legacy';
import { useAuthStore, useConfigStore, useThemeStore, useDialogStore } from '../store';
import type { ServerConfig } from '../types';

interface ServerConfigScreenProps {
  navigation?: any;
}

interface SettingsSectionCardProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  description: string;
  children: ReactNode;
  currentTheme: any;
}

const SettingsSectionCard: React.FC<SettingsSectionCardProps> = ({
  icon,
  title,
  description,
  children,
  currentTheme,
}) => (
  <View style={[styles.sectionCard, { backgroundColor: currentTheme.colors.surface }]}>
    <View style={styles.sectionHeaderRow}>
      <View style={[styles.sectionIconWrap, { backgroundColor: currentTheme.colors.background }]}>
        <Ionicons name={icon} size={18} color={currentTheme.colors.primary} />
      </View>
      <View style={styles.sectionCopy}>
        <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>{title}</Text>
        <Text style={[styles.sectionDescription, { color: currentTheme.colors.textSecondary }]}>{description}</Text>
      </View>
    </View>
    {children}
  </View>
);

interface SettingsNavRowProps {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  subtitle: string;
  onPress: () => void;
  currentTheme: any;
}

const SettingsNavRow: React.FC<SettingsNavRowProps> = ({ icon, title, subtitle, onPress, currentTheme }) => (
  <TouchableOpacity style={[styles.navRow, { backgroundColor: currentTheme.colors.background }]} onPress={onPress}>
    <View style={[styles.navRowIcon, { backgroundColor: currentTheme.colors.surface }]}>
      <Ionicons name={icon} size={18} color={currentTheme.colors.primary} />
    </View>
    <View style={styles.navRowCopy}>
      <Text style={[styles.navRowTitle, { color: currentTheme.colors.text }]}>{title}</Text>
      <Text style={[styles.navRowSubtitle, { color: currentTheme.colors.textSecondary }]}>{subtitle}</Text>
    </View>
    <Ionicons name="chevron-forward" size={18} color={currentTheme.colors.textSecondary} />
  </TouchableOpacity>
);

export const ServerConfigScreen: React.FC<ServerConfigScreenProps> = ({ navigation }) => {
  const {
    serverConfig,
    appMode,
    tidalUnlocked,
    tidalCloudUsername,
    hasTidalCloudCredentials,
    localLibraryPath,
    downloadLyricsForOffline,
    saveConfig,
    testConnection,
    isLoading,
    error,
    clearConfig,
    saveConfigToAccount,
    clearConfigFromAccount,
    setAppMode,
    setTidalUnlocked,
    setTidalCloudCredentials,
    setLocalLibraryPath,
    setDownloadLyricsForOffline,
  } = useConfigStore();
  const authUser = useAuthStore((s) => s.user);
  const isAdmin = useAuthStore((s) => s.isAdmin());
  const logout = useAuthStore((s) => s.logout);
  const { currentTheme } = useThemeStore();
  const showConfirm = useDialogStore((s) => s.showConfirm);
  const showMessage = useDialogStore((s) => s.showMessage);

  const [url, setUrl] = useState(serverConfig?.url || '');
  const [username, setUsername] = useState(serverConfig?.username || '');
  const [password, setPassword] = useState(serverConfig?.password || '');
  const [useLegacyAuth, setUseLegacyAuth] = useState(serverConfig?.useLegacyAuth || false);
  const [showPassword, setShowPassword] = useState(false);
  
  const [showTidalPrompt, setShowTidalPrompt] = useState(false);

  const normalizeUrl = (inputUrl: string): string => {
    let serverUrl = inputUrl.trim();
    // Remove trailing slashes
    serverUrl = serverUrl.replace(/\/+$/, '');
    // Remove /rest suffix if user included it — the API client adds it automatically
    serverUrl = serverUrl.replace(/\/rest\/?$/, '');
    return serverUrl;
  };

  const handlePickLocalFolder = async () => {
    try {
      const permissions = await StorageAccessFramework.requestDirectoryPermissionsAsync();
      if (permissions.granted) {
        setLocalLibraryPath(permissions.directoryUri);
        showMessage('Exito', 'Permisos concedidos y carpeta guardada correctamente.');
      }
    } catch (e) {
      console.error('Directory permissions error', e);
      showMessage('Error', 'No se pudo acceder a la carpeta.');
    }
  };

  const handleSave = async () => {
    if (!url || !username || !password) {
      showMessage('Error', 'Por favor completa todos los campos');
      return;
    }

    const config: ServerConfig = {
      url: normalizeUrl(url),
      username: username.trim(),
      password,
      useLegacyAuth,
    };

    const success = await saveConfig(config);

    if (success) {
      const done = (message: string) => showMessage('Exito', message, () => navigation?.goBack());

      if (authUser) {
        showConfirm({
          title: 'Guardar para inicio automatico',
          message: '¿Deseas guardar estas credenciales en tu cuenta para iniciar automaticamente en otros dispositivos o la proxima vez?',
          actions: [
            {
              label: 'No, solo este dispositivo',
              variant: 'cancel',
              onPress: () => done('Conexion configurada correctamente en este dispositivo.'),
            },
            {
              label: 'Si, guardar en mi cuenta',
              variant: 'primary',
              onPress: async () => {
                try {
                  await saveConfigToAccount(config);
                  done('Conexion configurada y guardada en tu cuenta.');
                } catch {
                  showMessage('Aviso', 'Se guardo localmente, pero no se pudo guardar en tu cuenta.');
                }
              },
            },
          ],
        });
        return;
      }

      done('Conexion configurada correctamente');
    } else {
      showMessage('Error', error || 'No se pudo conectar al servidor');
    }
  };

  const handleTest = async () => {
    if (!url || !username || !password) {
      showMessage('Error', 'Por favor completa todos los campos');
      return;
    }

    const config: ServerConfig = {
      url: normalizeUrl(url),
      username: username.trim(),
      password,
      useLegacyAuth,
    };

    const connected = await testConnection(config);

    if (connected) {
      showMessage('Exito', 'Conexion exitosa al servidor');
    } else {
      showMessage('Error', error || 'No se pudo conectar al servidor');
    }
  };

  const handleClear = () => {
    showConfirm({
      title: 'Confirmar',
      message: '¿Estas seguro de que deseas eliminar la configuracion?',
      actions: [
        { label: 'Cancelar', variant: 'cancel' },
        {
          label: 'Eliminar',
          variant: 'danger',
          onPress: async () => {
            await clearConfig();
            if (authUser) {
              await clearConfigFromAccount().catch(() => {});
            }
            setUrl('');
            setUsername('');
            setPassword('');
            setUseLegacyAuth(false);
          }
        },
      ],
    });
  };

  const handleLogout = () => {
    showConfirm({
      title: 'Cerrar sesion',
      message: '¿Seguro que deseas cerrar sesion en esta cuenta?',
      actions: [
        { label: 'Cancelar', variant: 'cancel' },
        {
          label: 'Cerrar sesion',
          variant: 'danger',
          onPress: async () => {
            await logout();
            navigation?.goBack?.();
          },
        },
      ],
    });
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      <View style={styles.header}>
        <Text style={[styles.eyebrow, { color: currentTheme.colors.textSecondary }]}>Ajustes</Text>
        <Text style={[styles.title, { color: currentTheme.colors.text }]}>
          Configuración premium
        </Text>
        <Text style={[styles.subtitle, { color: currentTheme.colors.textSecondary }]}>
          Cuenta, modo activo, descargas y conexiones en una sola superficie más clara y visual.
        </Text>
      </View>

      <View style={[styles.heroCard, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.heroTopRow}>
          <View style={[styles.heroPill, { backgroundColor: currentTheme.colors.background }]}>
            <Ionicons
              name={appMode === 'local' ? 'folder-outline' : appMode === 'tidal' ? 'musical-notes-outline' : 'cloud-outline'}
              size={14}
              color={currentTheme.colors.primary}
            />
            <Text style={[styles.heroPillText, { color: currentTheme.colors.textSecondary }]}>
              {appMode === 'local' ? 'Modo local' : appMode === 'tidal' ? 'Tidal activo' : 'Servidor / nube'}
            </Text>
          </View>
          {authUser ? (
            <View style={[styles.heroPill, { backgroundColor: currentTheme.colors.background }]}>
              <Ionicons name="person-outline" size={14} color={currentTheme.colors.primary} />
              <Text style={[styles.heroPillText, { color: currentTheme.colors.textSecondary }]} numberOfLines={1}>
                {authUser.email}
              </Text>
            </View>
          ) : null}
        </View>

        <Text style={[styles.heroTitle, { color: currentTheme.colors.text }]}>
          {appMode === 'local'
            ? 'Tu biblioteca del dispositivo está lista'
            : appMode === 'tidal'
              ? 'Tu acceso a Tidal está configurado'
              : serverConfig
                ? 'Tu servidor está enlazado'
                : 'Termina de conectar tu servidor'}
        </Text>
        <Text style={[styles.heroDescription, { color: currentTheme.colors.textSecondary }]}>
          {appMode === 'local'
            ? 'Gestiona carpetas, descargas y apariencia desde una vista más cuidada.'
            : appMode === 'tidal'
              ? 'Ajusta descargas, apariencia y acceso premium sin salir de esta pantalla.'
              : serverConfig
                ? 'Revisa credenciales, sincronización y herramientas de forma más ordenada.'
                : 'Introduce URL, usuario y contraseña para dejar lista la experiencia de nube.'}
        </Text>

        <View style={styles.heroStats}>
          <View style={[styles.heroStatCard, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>
              {authUser ? '1' : '0'}
            </Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>cuentas activas</Text>
          </View>
          <View style={[styles.heroStatCard, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>
              {downloadLyricsForOffline ? 'On' : 'Off'}
            </Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>letras offline</Text>
          </View>
          <View style={[styles.heroStatCard, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.heroStatValue, { color: currentTheme.colors.text }]}>
              {serverConfig || appMode === 'local' || appMode === 'tidal' ? 'OK' : 'Pend.'}
            </Text>
            <Text style={[styles.heroStatLabel, { color: currentTheme.colors.textSecondary }]}>estado</Text>
          </View>
        </View>
      </View>

      <View style={styles.form}>
        <SettingsSectionCard
          icon="swap-horizontal-outline"
          title="Modo de uso"
          description="Selecciona si quieres entrar con tu música local, tu servidor o el catálogo de Tidal."
          currentTheme={currentTheme}
        >
          <View style={[styles.tabContainer, { backgroundColor: currentTheme.colors.background }]}>
            <TouchableOpacity 
              style={[styles.tabButton, appMode === 'local' && !showTidalPrompt && { backgroundColor: currentTheme.colors.primary }]} 
              onPress={() => { setShowTidalPrompt(false); setAppMode('local'); }}
            >
              <Ionicons name="folder-outline" size={16} color={appMode === 'local' && !showTidalPrompt ? currentTheme.colors.black : currentTheme.colors.text} />
              <Text style={[styles.tabButtonText, { color: appMode === 'local' && !showTidalPrompt ? currentTheme.colors.black : currentTheme.colors.text }]}>Local</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={[styles.tabButton, appMode === 'cloud' && !showTidalPrompt && { backgroundColor: currentTheme.colors.primary }]} 
              onPress={() => { setShowTidalPrompt(false); setAppMode('cloud'); }}
            >
              <Ionicons name="cloud-outline" size={16} color={appMode === 'cloud' && !showTidalPrompt ? currentTheme.colors.black : currentTheme.colors.text} />
              <Text style={[styles.tabButtonText, { color: appMode === 'cloud' && !showTidalPrompt ? currentTheme.colors.black : currentTheme.colors.text }]}>Nube</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={[styles.tabButton, (appMode === 'tidal' || showTidalPrompt) && { backgroundColor: currentTheme.colors.primary }]} 
              onPress={() => {
                if (!isAdmin) {
                  showMessage('Solo administradores', 'La opcion Tidal esta limitada a cuentas administradoras.');
                  return;
                }
                setShowTidalPrompt(false);
                setTidalUnlocked(true);
                setTidalCloudCredentials(authUser?.email || 'admin', 'bearer-session');
                setAppMode('tidal');
              }}
            >
              <Ionicons name="musical-notes-outline" size={16} color={(appMode === 'tidal' || showTidalPrompt) ? currentTheme.colors.black : currentTheme.colors.text} />
              <Text style={[styles.tabButtonText, { color: (appMode === 'tidal' || showTidalPrompt) ? currentTheme.colors.black : currentTheme.colors.text }]}>Tidal</Text>
            </TouchableOpacity>
          </View>
          <Text style={[styles.sectionFootnote, { color: currentTheme.colors.textSecondary }]}>
            Activo ahora: {appMode === 'local' ? 'Local' : appMode === 'tidal' ? 'Tidal' : 'Nube'}
          </Text>
        </SettingsSectionCard>

        {authUser && (
          <SettingsSectionCard
            icon="person-circle-outline"
            title="Cuenta"
            description="Gestiona tu sesión y el estado de tu cuenta dentro de la app."
            currentTheme={currentTheme}
          >
            <View style={[styles.accountCard, { backgroundColor: currentTheme.colors.background }]}>
              <View style={styles.accountRow}>
                <View style={styles.accountInfo}>
                  <Text style={[styles.accountLabel, { color: currentTheme.colors.textSecondary }]}>Sesión</Text>
                  <Text style={[styles.accountEmail, { color: currentTheme.colors.text }]} numberOfLines={1}>
                    {authUser.email}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[styles.accountLogoutButton, { borderColor: '#ff4444' }]}
                  onPress={handleLogout}
                >
                  <Ionicons name="log-out-outline" size={18} color="#ff4444" />
                  <Text style={styles.accountLogoutText}>Cerrar sesión</Text>
                </TouchableOpacity>
              </View>
            </View>
          </SettingsSectionCard>
        )}

        {appMode === 'local' && (
          <SettingsSectionCard
            icon="folder-open-outline"
            title="Biblioteca local"
            description="Elige la carpeta con tu música para escanearla y usarla como biblioteca principal."
            currentTheme={currentTheme}
          >
          <View style={[styles.localContainer, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.label, { color: currentTheme.colors.text }]}>Carpeta de Música Local</Text>
            <Text style={[styles.hint, { color: currentTheme.colors.textSecondary, marginBottom: 16 }]}>
              Selecciona la carpeta donde tienes guardada tu música para que la aplicación tenga permisos de lectura y pueda escanearla.
            </Text>
            
            <View style={[styles.localPathContainer, { backgroundColor: currentTheme.colors.surface }]}>
              <Ionicons name="folder-open" size={24} color={currentTheme.colors.primary} />
              <Text style={[styles.localPathText, { color: localLibraryPath ? currentTheme.colors.text : currentTheme.colors.textSecondary }]} numberOfLines={2}>
                {localLibraryPath ? decodeURIComponent(localLibraryPath) : 'Ninguna carpeta seleccionada'}
              </Text>
            </View>

            <TouchableOpacity
              style={[styles.button, { backgroundColor: currentTheme.colors.primary, marginTop: 16 }]}
              onPress={handlePickLocalFolder}
            >
              <Ionicons name="folder-outline" size={20} color={currentTheme.colors.black} />
              <Text style={[styles.buttonText, { color: currentTheme.colors.black }]}>
                Seleccionar Carpeta
              </Text>
            </TouchableOpacity>

            {Boolean(localLibraryPath) && (
              <TouchableOpacity
                style={[styles.button, styles.clearButton, { marginTop: 16 }]}
                onPress={() => setLocalLibraryPath(null)}
              >
                <Ionicons name="trash" size={20} color="#ff4444" />
                <Text style={[styles.buttonText, styles.clearButtonText]}>Borrar Carpeta</Text>
              </TouchableOpacity>
            )}
          </View>
          </SettingsSectionCard>
        )}

        <SettingsSectionCard
          icon="download-outline"
          title="Descargas"
          description="Controla las letras offline y entra rápido al centro de descargas."
          currentTheme={currentTheme}
        >
        <View style={[styles.localContainer, { backgroundColor: currentTheme.colors.background }]}>
          <View style={styles.switchContainer}>
            <View style={styles.switchLabel}>
              <Text style={[styles.label, { color: currentTheme.colors.text }]}>Descargar letras con playlists</Text>
              <Text style={[styles.switchHint, { color: currentTheme.colors.textSecondary }]}>
                Cuando descargues una playlist, también se guardarán las letras disponibles para verlas sin conexión.
              </Text>
            </View>
            <Switch
              value={downloadLyricsForOffline}
              onValueChange={setDownloadLyricsForOffline}
              trackColor={{ false: '#404040', true: currentTheme.colors.primary }}
              thumbColor="#ffffff"
            />
          </View>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: currentTheme.colors.background, marginTop: 16 }]}
            onPress={() => navigation?.navigate('Downloads')}
          >
            <Ionicons name="download-outline" size={20} color={currentTheme.colors.text} />
            <Text style={[styles.buttonText, { color: currentTheme.colors.text }]}>Abrir Centro de Descargas</Text>
          </TouchableOpacity>
        </View>
        </SettingsSectionCard>

        {appMode === 'tidal' && !showTidalPrompt && (
          <SettingsSectionCard
            icon="musical-notes-outline"
            title="Tidal"
            description="Estado del acceso premium y atajo para volver a tu biblioteca."
            currentTheme={currentTheme}
          >
          <View style={[styles.localContainer, { backgroundColor: currentTheme.colors.background }]}>
            <Ionicons name="checkmark-circle" size={48} color={currentTheme.colors.primary} style={{ alignSelf: 'center', marginBottom: 16 }} />
            <Text style={[styles.label, { color: currentTheme.colors.text, textAlign: 'center' }]}>Tidal Activado</Text>
            <Text style={[styles.hint, { color: currentTheme.colors.textSecondary, textAlign: 'center', marginBottom: 24 }]}>
              Estás conectado y listo para escuchar el catálogo de Tidal.
            </Text>
            <TouchableOpacity
              style={[styles.button, { backgroundColor: currentTheme.colors.primary }]}
              onPress={() => navigation?.goBack()}
            >
              <Text style={[styles.buttonText, { color: currentTheme.colors.black }]}>Ir a mi Biblioteca</Text>
            </TouchableOpacity>
          </View>
          </SettingsSectionCard>
        )}

        {appMode === 'cloud' && !showTidalPrompt && (
          <SettingsSectionCard
            icon="cloud-outline"
            title="Navidrome / Subsonic"
            description="Introduce la URL y tus credenciales del servidor para sincronizar tu biblioteca."
            currentTheme={currentTheme}
          >
            <View style={styles.inputGroup}>
          <Text style={[styles.label, { color: currentTheme.colors.text }]}>URL del Servidor</Text>
          <TextInput
            style={[styles.input, { backgroundColor: currentTheme.colors.background, color: currentTheme.colors.text }]}
            value={url}
            onChangeText={setUrl}
            placeholder="https://tu-servidor.com"
            placeholderTextColor={currentTheme.colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
          />
          <Text style={[styles.hint, { color: currentTheme.colors.textSecondary }]}>
            Ej: https://music.example.com o http://192.168.1.100:4533
          </Text>
        </View>

        <View style={styles.inputGroup}>
          <Text style={[styles.label, { color: currentTheme.colors.text }]}>Usuario</Text>
          <TextInput
            style={[styles.input, { backgroundColor: currentTheme.colors.background, color: currentTheme.colors.text }]}
            value={username}
            onChangeText={setUsername}
            placeholder="Tu nombre de usuario"
            placeholderTextColor={currentTheme.colors.textSecondary}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>

        <View style={styles.inputGroup}>
          <Text style={[styles.label, { color: currentTheme.colors.text }]}>Contraseña</Text>
          <View style={styles.passwordContainer}>
            <TextInput
              style={[styles.input, styles.passwordInput, { backgroundColor: currentTheme.colors.background, color: currentTheme.colors.text }]}
              value={password}
              onChangeText={setPassword}
              placeholder="Tu contraseña"
              placeholderTextColor={currentTheme.colors.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
            />
            <TouchableOpacity
              style={styles.eyeButton}
              onPress={() => setShowPassword(!showPassword)}
            >
              <Ionicons
                name={showPassword ? 'eye-off' : 'eye'}
                size={24}
                color={currentTheme.colors.textSecondary}
              />
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.switchContainer}>
          <View style={styles.switchLabel}>
            <Text style={[styles.label, { color: currentTheme.colors.text }]}>Autenticación Legacy</Text>
            <Text style={[styles.switchHint, { color: currentTheme.colors.textSecondary }]}>
              Para servidores antiguos que no soportan token auth
            </Text>
          </View>
          <Switch
            value={useLegacyAuth}
            onValueChange={setUseLegacyAuth}
            trackColor={{ false: '#404040', true: currentTheme.colors.primary }}
            thumbColor="#ffffff"
          />
        </View>

        {Boolean(error) && (
          <View style={styles.errorContainer}>
            <Ionicons name="alert-circle" size={20} color="#ff4444" />
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        <View style={styles.buttonContainer}>
          {authUser && (
            <Text style={[styles.switchHint, { marginBottom: 8 }]}>
              Al guardar, la configuración de Navidrome se sincroniza automáticamente con tu cuenta.
            </Text>
          )}

          <TouchableOpacity
            style={[styles.button, styles.testButton]}
            onPress={handleTest}
            disabled={isLoading}
          >
            {isLoading ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <>
                <Ionicons name="wifi" size={20} color="#ffffff" />
                <Text style={styles.buttonText}>Probar Conexión</Text>
              </>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.button, styles.saveButton]}
            onPress={handleSave}
            disabled={isLoading}
          >
            {isLoading ? (
              <ActivityIndicator color="#ffffff" />
            ) : (
              <>
                <Ionicons name="save" size={20} color="#ffffff" />
                <Text style={styles.buttonText}>Guardar Configuración</Text>
              </>
            )}
          </TouchableOpacity>

          {serverConfig && (
            <TouchableOpacity
              style={[styles.button, styles.clearButton]}
              onPress={handleClear}
              disabled={isLoading}
            >
              <Ionicons name="trash" size={20} color="#ff4444" />
              <Text style={[styles.buttonText, styles.clearButtonText]}>
                Eliminar Configuración
              </Text>
            </TouchableOpacity>
          )}

        </View>

        <View style={[styles.infoContainer, { backgroundColor: currentTheme.colors.background }]}>
          <Text style={[styles.infoTitle, { color: currentTheme.colors.text }]}>Servidores compatibles</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Navidrome</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Airsonic / Airsonic-Advanced</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Subsonic</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Funkwhale</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Gonic</Text>
          <Text style={[styles.infoText, { color: currentTheme.colors.textSecondary }]}>• Ampache (con API Subsonic)</Text>
        </View>
        </SettingsSectionCard>
        )}

        <SettingsSectionCard
          icon="construct-outline"
          title="Herramientas y apariencia"
          description="Accesos rápidos a personalización, dispositivos y sesiones colaborativas."
          currentTheme={currentTheme}
        >
          <SettingsNavRow
            icon="color-palette-outline"
            title="Apariencia"
            subtitle="Cambia el tema visual y el estilo del widget."
            onPress={() => navigation?.navigate('Themes')}
            currentTheme={currentTheme}
          />
          <SettingsNavRow
            icon="tv-outline"
            title="Dispositivos"
            subtitle="Vincula la app con otros dispositivos como la TV."
            onPress={() => navigation?.navigate('Devices')}
            currentTheme={currentTheme}
          />
          {appMode === 'cloud' ? (
            <SettingsNavRow
              icon="people-outline"
              title="Jam"
              subtitle="Crea o únete a una sesión compartida en la misma nube."
              onPress={() => navigation?.navigate('Jam')}
              currentTheme={currentTheme}
            />
          ) : null}
        </SettingsSectionCard>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    paddingHorizontal: 24,
    paddingTop: 60,
    paddingBottom: 10,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 8,
  },
  title: {
    fontSize: 30,
    fontWeight: '800',
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
  },
  heroCard: {
    marginHorizontal: 24,
    marginTop: 8,
    borderRadius: 28,
    padding: 20,
    marginBottom: 20,
  },
  heroTopRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  heroPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 6,
    maxWidth: '100%',
  },
  heroPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  heroTitle: {
    fontSize: 26,
    fontWeight: '800',
    marginTop: 16,
  },
  heroDescription: {
    fontSize: 14,
    lineHeight: 21,
    marginTop: 10,
  },
  heroStats: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
  },
  heroStatCard: {
    flex: 1,
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  heroStatValue: {
    fontSize: 18,
    fontWeight: '800',
  },
  heroStatLabel: {
    fontSize: 12,
    marginTop: 2,
  },
  form: {
    paddingHorizontal: 24,
    paddingTop: 0,
    paddingBottom: 48,
  },
  tabContainer: {
    flexDirection: 'row',
    borderRadius: 18,
    marginTop: 14,
    padding: 4,
    gap: 4,
  },
  tabButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    padding: 12,
    borderRadius: 14,
    gap: 8,
  },
  tabButtonText: {
    fontSize: 14,
    fontWeight: '700',
  },
  sectionCard: {
    borderRadius: 26,
    padding: 18,
    marginBottom: 18,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    marginBottom: 14,
  },
  sectionIconWrap: {
    width: 42,
    height: 42,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  sectionCopy: {
    flex: 1,
  },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  sectionDescription: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 4,
  },
  sectionFootnote: {
    fontSize: 12,
    marginTop: -6,
  },
  accountCard: {
    borderRadius: 18,
    padding: 14,
  },
  accountRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  accountInfo: {
    flex: 1,
  },
  accountLabel: {
    fontSize: 12,
    marginBottom: 2,
  },
  accountEmail: {
    fontSize: 14,
    fontWeight: '600',
  },
  accountLogoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  accountLogoutText: {
    color: '#ff4444',
    fontWeight: '600',
    fontSize: 13,
  },
  inputGroup: {
    marginBottom: 16,
  },
  localContainer: {
    padding: 16,
    borderRadius: 20,
  },
  localPathContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 14,
    borderRadius: 16,
    gap: 12,
  },
  label: {
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 8,
  },
  input: {
    borderRadius: 16,
    padding: 12,
    fontSize: 16,
  },
  localPathText: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
  },
  hint: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 6,
  },
  passwordContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  passwordInput: {
    flex: 1,
  },
  eyeButton: {
    position: 'absolute',
    right: 16,
  },
  switchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 0,
  },
  switchLabel: {
    flex: 1,
    paddingRight: 12,
  },
  switchHint: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 18,
  },
  errorContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 68, 68, 0.1)',
    padding: 12,
    borderRadius: 14,
    marginTop: 16,
    marginBottom: 16,
  },
  errorText: {
    color: '#ff4444',
    marginLeft: 8,
    flex: 1,
  },
  buttonContainer: {
    gap: 12,
    marginTop: 16,
  },
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    borderRadius: 16,
    gap: 8,
  },
  testButton: {
    backgroundColor: '#404040',
  },
  saveButton: {
    backgroundColor: '#B22222',
  },
  clearButton: {
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: '#ff4444',
  },
  buttonText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
  },
  clearButtonText: {
    color: '#ff4444',
  },
  infoContainer: {
    padding: 16,
    borderRadius: 18,
  },
  infoTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 8,
  },
  infoText: {
    fontSize: 13,
    marginBottom: 4,
    lineHeight: 18,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 18,
    padding: 14,
    marginTop: 10,
  },
  navRowIcon: {
    width: 38,
    height: 38,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  navRowCopy: {
    flex: 1,
    paddingRight: 10,
  },
  navRowTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  navRowSubtitle: {
    fontSize: 12,
    lineHeight: 18,
    marginTop: 3,
  },
});

export default ServerConfigScreen;
