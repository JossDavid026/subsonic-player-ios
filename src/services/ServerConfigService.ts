import type { ServerConfig } from '../types';
import { isLocalNetworkHost } from '../utils/networkPolicy';

export interface ServerConfigValidation {
  config: ServerConfig | null;
  error: string | null;
  warning: string | null;
}

/**
 * Owns normalization and validation of remote server configuration.
 * Keeping this policy outside UI and stores makes every entry point apply
 * the same security rules (local entry, secure storage and cloud restore).
 */
export class ServerConfigService {
  static validate(config: ServerConfig): ServerConfigValidation {
    const username = config.username.trim();
    const password = config.password;
    const rawUrl = config.url.trim();

    if (!rawUrl || !username || !password) {
      return { config: null, error: 'Completa la URL, el usuario y la contraseña.', warning: null };
    }

    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { config: null, error: 'La URL del servidor no es válida.', warning: null };
    }

    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { config: null, error: 'La URL debe usar HTTPS o HTTP.', warning: null };
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return {
        config: null,
        error: 'La URL no debe incluir credenciales y necesita un host válido.',
        warning: null,
      };
    }
    if (parsed.search || parsed.hash) {
      return { config: null, error: 'La URL base no debe incluir parámetros ni fragmentos.', warning: null };
    }

    // La app habilita tráfico en claro en Android para poder hablar con un
    // Navidrome doméstico sin certificado; el límite real se aplica aquí, no en
    // la plataforma: hacia internet la contraseña iría legible y no se permite.
    const isLocal = isLocalNetworkHost(parsed.hostname);
    if (parsed.protocol === 'http:' && !isLocal) {
      return {
        config: null,
        error:
          'HTTP sólo se permite hacia servidores de tu red local. ' +
          'Para un servidor accesible desde internet usa HTTPS.',
        warning: null,
      };
    }

    parsed.pathname = parsed.pathname.replace(/\/rest\/?$/i, '').replace(/\/+$/, '');
    const normalizedUrl = parsed.toString().replace(/\/$/, '');

    return {
      config: { ...config, url: normalizedUrl, username, password },
      error: null,
      warning: parsed.protocol === 'http:'
        ? 'HTTP no cifra tus credenciales. Úsalo solamente en una red local de confianza.'
        : null,
    };
  }
}
