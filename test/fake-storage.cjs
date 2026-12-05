/**
 * Sistema de archivos, transporte de descargas y AsyncStorage simulados en
 * memoria, con la misma forma que usan `CacheManager` y `downloadStore`.
 *
 * Las transferencias no terminan solas: la prueba decide cuándo llegan bytes,
 * cuándo acaban y con qué respuesta, que es justo lo que hay que controlar para
 * reproducir cortes, cancelaciones y carreras.
 */
const { createLoader } = require('./helpers/load-typescript.cjs');

const ID3 = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x21]);

function audioBody(size, head = ID3) {
  return { size, head: Uint8Array.from(head) };
}

function textBody(text) {
  const head = Uint8Array.from(Buffer.from(text));
  return { size: head.length, head };
}

function createFakeStorage(options = {}) {
  const files = new Map(); // uri → { size, head }
  const dirs = new Set(['file:///private']);
  const transfers = [];
  const store = new Map();
  const storage = { failWrites: false, failReads: null, writes: [] };

  const join = (parts) => parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/').replace(/\/+$/, '');

  class Directory {
    constructor(...parts) { this.uri = join(parts); }
    get exists() { return dirs.has(this.uri); }
    create() {
      if (dirs.has(this.uri)) throw new Error(`Directory exists: ${this.uri}`);
      dirs.add(this.uri);
    }
    delete() {
      const prefix = `${this.uri}/`;
      for (const uri of [...files.keys()]) if (uri.startsWith(prefix)) files.delete(uri);
      for (const uri of [...dirs]) if (uri === this.uri || uri.startsWith(prefix)) dirs.delete(uri);
    }
    list() {
      const prefix = `${this.uri}/`;
      const direct = (uri) => uri.startsWith(prefix) && !uri.slice(prefix.length).includes('/');
      return [
        ...[...dirs].filter(direct).map((uri) => new Directory(uri)),
        ...[...files.keys()].filter(direct).map((uri) => new File(uri)),
      ];
    }
  }

  class File {
    constructor(...parts) { this.uri = join(parts); }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.size ?? 0; }
    delete() {
      if (!files.has(this.uri)) throw new Error(`No such file: ${this.uri}`);
      files.delete(this.uri);
    }
    move(destination) {
      if (!files.has(this.uri)) throw new Error(`No such file: ${this.uri}`);
      if (files.has(destination.uri)) throw new Error(`Destination exists: ${destination.uri}`);
      if (options.failMove) throw new Error('move failed');
      files.set(destination.uri, files.get(this.uri));
      files.delete(this.uri);
      this.uri = destination.uri;
    }
    open() {
      const content = files.get(this.uri);
      if (!content) throw new Error(`No such file: ${this.uri}`);
      return { readBytes: (length) => content.head.slice(0, length), close() { } };
    }
    static async downloadFileAsync(url, target) {
      const body = options.images ? options.images(url) : audioBody(2048, [0xff, 0xd8, 0xff]);
      if (!body) throw new Error('image download failed');
      files.set(target.uri, body);
      return target;
    }
  }

  const legacy = {
    createDownloadResumable(url, fileUri, _options, callback) {
      let settle;
      const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
      const transfer = {
        url,
        fileUri,
        started: false,
        cancelled: false,
        settled: false,
        /** Llegan `written` bytes: el temporal crece, como en una descarga real. */
        progress(written, expected = -1) {
          files.set(fileUri, audioBody(written));
          callback?.({ totalBytesWritten: written, totalBytesExpectedToWrite: expected });
        },
        /** Termina con una respuesta completa. */
        finish({ status = 200, headers = {}, body = audioBody(1024 * 1024) } = {}) {
          files.set(fileUri, body);
          transfer.settled = true;
          settle.resolve({ uri: fileUri, status, headers, mimeType: null });
        },
        /** Corte de red. */
        fail(error = new Error('unexpected end of stream')) {
          transfer.settled = true;
          settle.reject(error);
        },
        /** La capa nativa confirma la cancelación. */
        confirmCancel() {
          transfer.settled = true;
          settle.resolve(undefined);
        },
      };
      transfers.push(transfer);
      return {
        downloadAsync() {
          transfer.started = true;
          options.onTransfer?.(transfer);
          return result;
        },
        async cancelAsync() {
          transfer.cancelled = true;
          if (options.cancelImmediately !== false) transfer.confirmCancel();
        },
      };
    },
  };

  const AsyncStorage = {
    async getItem(key) {
      if (storage.failReads && storage.failReads(key)) throw new Error('Row too big to fit into CursorWindow');
      return store.has(key) ? store.get(key) : null;
    },
    async setItem(key, value) {
      if (storage.failWrites) throw new Error('SQLITE_FULL');
      storage.writes.push(key);
      store.set(key, String(value));
    },
    async removeItem(key) { store.delete(key); },
    async getAllKeys() { return [...store.keys()]; },
    async multiRemove(keys) { for (const key of keys) store.delete(key); },
  };

  const mocks = {
    'react-native': { Platform: { OS: 'android' }, NativeModules: {} },
    'expo-file-system': { File, Directory, Paths: { document: 'file:///private' } },
    'expo-file-system/legacy': legacy,
    '@react-native-async-storage/async-storage': { __esModule: true, default: AsyncStorage },
  };

  return {
    files,
    dirs,
    transfers,
    store,
    storage,
    mocks,
    AsyncStorage,
    /** Crea un archivo directamente, como lo habría dejado una versión anterior. */
    putFile(uri, size, head = ID3) { files.set(uri, audioBody(size, head)); },
    cacheUri: (name) => `file:///private/music_cache/${name}`,
    /** Transferencias iniciadas y aún sin respuesta. */
    pending: () => transfers.filter((transfer) => transfer.started && !transfer.settled),
  };
}

/**
 * Carga `CacheManager` contra un almacenamiento simulado. Los reintentos usan
 * esperas reales de milisegundos en lugar de segundos.
 */
function loadCacheManager(fake, extraMocks = {}) {
  const quickTimeout = (fn, ms, ...args) => setTimeout(fn, ms <= 5000 ? Math.min(ms, 5) : ms, ...args);
  const load = createLoader({ ...fake.mocks, ...extraMocks }, {
    console: { log: () => { }, warn: () => { }, error: () => { } },
    setTimeout: quickTimeout,
  });
  return { load, CacheManager: load('src/services/CacheManager.ts').CacheManager };
}

/** Deja correr las promesas y temporizadores pendientes. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await new Promise((resolve) => setTimeout(resolve, 8));
}

module.exports = { createFakeStorage, loadCacheManager, settle, audioBody, textBody, ID3 };
