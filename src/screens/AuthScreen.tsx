import React, { useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useAuthStore, useThemeStore, useDialogStore } from '../store';

function mapAuthErrorMessage(error: unknown): string {
  const raw = String((error as any)?.message || '').toLowerCase();
  if (raw.includes('invalid_credentials')) {
    return 'Credenciales inválidas.\n\nVerifica correo y contraseña (respetan mayúsculas y símbolos).';
  }
  if (raw.includes('email_already_exists')) {
    return 'Ese correo ya está registrado. Intenta iniciar sesión.';
  }
  if (raw.includes('password must be at least 8 chars')) {
    return 'La contraseña debe tener al menos 8 caracteres.';
  }
  if (raw.includes('failed to fetch') || raw.includes('network request failed')) {
    return 'No se pudo conectar al servidor.\n\nRevisa tu conexión e intenta de nuevo.';
  }
  return 'No se pudo iniciar sesión en este momento.\nInténtalo nuevamente.';
}

export const AuthScreen: React.FC = () => {
  const navigation = useNavigation();
  const { currentTheme } = useThemeStore();
  const { login, register, skipToLocalOnly, isLoading } = useAuthStore();
  const showMessage = useDialogStore((state) => state.showMessage);
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');

  const onSubmit = async () => {
    try {
      if (!email.trim() || !password) {
        showMessage('Error', 'Correo y contraseña son obligatorios');
        return;
      }
      if (mode === 'register') {
        if (!name.trim()) {
          showMessage('Error', 'Nombre es obligatorio');
          return;
        }
        await register(email, name, password);
      } else {
        await login(email, password);
      }
    } catch (e) {
      showMessage(mode === 'register' ? 'No se pudo registrar' : 'No se pudo iniciar sesion', mapAuthErrorMessage(e));
    }
  };

  const onSkip = async () => {
    await skipToLocalOnly();
    if (navigation.isFocused() && navigation.canGoBack()) navigation.goBack();
  };

  return (
    <View style={[styles.container, { backgroundColor: currentTheme.colors.background }]}>
      <Text style={[styles.title, { color: currentTheme.colors.text }]}>Bienvenido</Text>
      <Text style={[styles.subtitle, { color: currentTheme.colors.textSecondary }]}>
        Inicia sesión o usa solo datos locales
      </Text>

      <View style={[styles.tabs, { backgroundColor: currentTheme.colors.surface }]}>
        <TouchableOpacity style={[styles.tab, mode === 'login' && { backgroundColor: currentTheme.colors.primary }]} onPress={() => setMode('login')}>
          <Text style={{ color: mode === 'login' ? currentTheme.colors.black : currentTheme.colors.text }}>Entrar</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.tab, mode === 'register' && { backgroundColor: currentTheme.colors.primary }]} onPress={() => setMode('register')}>
          <Text style={{ color: mode === 'register' ? currentTheme.colors.black : currentTheme.colors.text }}>Registro</Text>
        </TouchableOpacity>
      </View>

      <TextInput
        style={[styles.input, { backgroundColor: currentTheme.colors.surface, color: currentTheme.colors.text }]}
        placeholder="correo@ejemplo.com"
        placeholderTextColor={currentTheme.colors.textSecondary}
        autoCapitalize="none"
        value={email}
        onChangeText={setEmail}
      />
      {mode === 'register' && (
        <TextInput
          style={[styles.input, { backgroundColor: currentTheme.colors.surface, color: currentTheme.colors.text }]}
          placeholder="Nombre"
          placeholderTextColor={currentTheme.colors.textSecondary}
          value={name}
          onChangeText={setName}
        />
      )}
      <TextInput
        style={[styles.input, { backgroundColor: currentTheme.colors.surface, color: currentTheme.colors.text }]}
        placeholder="Contraseña"
        placeholderTextColor={currentTheme.colors.textSecondary}
        secureTextEntry
        value={password}
        onChangeText={setPassword}
      />

      <TouchableOpacity style={[styles.button, { backgroundColor: currentTheme.colors.primary }]} onPress={onSubmit} disabled={isLoading}>
        <Text style={{ color: currentTheme.colors.black, fontWeight: '700' }}>
          {isLoading ? 'Procesando...' : mode === 'register' ? 'Crear cuenta' : 'Iniciar sesión'}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity style={styles.skipButton} onPress={onSkip} disabled={isLoading}>
        <Text style={{ color: currentTheme.colors.textSecondary }}>Omitir (usar app sin cuenta)</Text>
      </TouchableOpacity>
      {navigation.canGoBack() && (
        <TouchableOpacity accessibilityRole="button" style={styles.skipButton} onPress={() => navigation.goBack()}>
          <Text style={{ color: currentTheme.colors.textSecondary }}>Volver</Text>
        </TouchableOpacity>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, padding: 24, justifyContent: 'center' },
  title: { fontSize: 30, fontWeight: '700', marginBottom: 8 },
  subtitle: { fontSize: 15, marginBottom: 24 },
  tabs: { flexDirection: 'row', borderRadius: 10, padding: 4, marginBottom: 16 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 8 },
  input: { borderRadius: 8, padding: 14, marginBottom: 10 },
  button: { borderRadius: 10, paddingVertical: 14, alignItems: 'center', marginTop: 6 },
  skipButton: { alignItems: 'center', marginTop: 18 },
});

export default AuthScreen;

