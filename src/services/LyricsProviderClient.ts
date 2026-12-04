import appConfig from '../../app.json';

const REQUEST_TIMEOUT_MS = 6_000;
const FAILURE_COOLDOWN_MS = 30_000;
// El identificador genérico de OkHttp recibe 520; LRCLIB recomienda identificar la aplicación.
const USER_AGENT = `SubsonicPlayer/${appConfig.expo.version} (+https://github.com/DavidGC026/subsonic-player)`;

/** Cada proveedor conserva su propia cola y su propio plazo de recuperación. */
export class LyricsProviderClient {
    private queue: Promise<unknown> = Promise.resolve();
    private nextRequestAt = 0;

    constructor(private readonly name: string, private readonly baseUrl: string) {}

    get(path: string): Promise<unknown> {
        const request = this.queue.then(async () => {
            const pause = this.nextRequestAt - Date.now();
            if (pause > 1_000) throw new Error(`${this.name} está temporalmente en pausa. Intenta de nuevo en unos minutos.`);
            if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause));
            return this.send(path);
        });
        this.queue = request.catch(() => {});
        return request;
    }

    private async send(path: string): Promise<unknown> {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
            let response: Response;
            try {
                response = await fetch(`${this.baseUrl}${path}`, {
                    signal: controller.signal, headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
                });
            } catch {
                this.nextRequestAt = Date.now() + FAILURE_COOLDOWN_MS;
                throw new Error(`No se pudo conectar con ${this.name}.`);
            }
            if (response.status === 404) return null;
            const retryAfter = response.headers.get('Retry-After');
            if (response.status === 429 || (response.status >= 500 && retryAfter !== null)) {
                const seconds = retryAfter === null ? NaN : Number(retryAfter);
                const until = Number.isFinite(seconds) && seconds >= 0
                    ? Date.now() + seconds * 1000 : Date.parse(retryAfter || '');
                this.nextRequestAt = Math.max(Date.now() + 1000, Number.isFinite(until) ? until : Date.now() + 60_000);
                throw new Error(`${this.name} está ocupado. Intenta de nuevo en unos minutos.`);
            }
            if (!response.ok) {
                this.nextRequestAt = Date.now() + FAILURE_COOLDOWN_MS;
                throw new Error(`${this.name} no está disponible (HTTP ${response.status}).`);
            }
            try {
                return await response.json();
            } catch {
                this.nextRequestAt = Date.now() + FAILURE_COOLDOWN_MS;
                throw new Error(`${this.name} devolvió una respuesta incompleta o inválida.`);
            }
        } finally {
            clearTimeout(timeout);
            this.nextRequestAt = Math.max(this.nextRequestAt, Date.now() + 250);
        }
    }
}
