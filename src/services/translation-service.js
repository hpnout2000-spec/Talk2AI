/* ════════════════════════════════════════════════════════════════════
   Offline Translation Service — Firefox Translations (Bergamot WASM v3.0)
   100% local, offline, uncensored CPU neural translation (Mozilla v2.1 EN↔RU).
   Runs inside a dedicated Web Worker — zero UI freeze & zero conflict with
   Transformers.js embeddings.
   ════════════════════════════════════════════════════════════════════ */

// One dedicated Web Worker per language direction (matches Firefox's architecture)
// so each Bergamot WASM heap stays clean, isolated, and never runs out of memory.
const workers = {
  'en-ru': null,
  'ru-en': null,
};
let nextRequestId = 1;
const pendingByPair = {
  'en-ru': new Map(),
  'ru-en': new Map(),
};

const loadedPairs = {
  'en-ru': false,
  'ru-en': false,
};

const initPromises = {
  'en-ru': null,
  'ru-en': null,
};

// In-memory fallback flags in case browser localStorage quota is exceeded
const installedMemory = {
  'en-ru': false,
  'ru-en': false,
};

function safeSetStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (e) {
    console.warn(`[Translation] localStorage unavailable for ${key}:`, e);
  }
}

function safeGetStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function getWorker(langPair) {
  const pair = langPair === 'ru-en' ? 'ru-en' : 'en-ru';
  if (workers[pair]) return workers[pair];
  const workerUrl = new URL('../workers/bergamot-translation-worker.js', import.meta.url);
  const w = new Worker(workerUrl);

  w.onmessage = (event) => {
    const { id, ok, translation, error } = event.data || {};
    const pending = pendingByPair[pair];
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    if (ok) {
      entry.resolve({ translation });
    } else {
      entry.reject(new Error(error || 'Bergamot translation error'));
    }
  };

  w.onerror = (err) => {
    const msg = err?.message || 'Bergamot worker crashed';
    console.error(`[Translation Worker Error (${pair})]`, err);
    const pending = pendingByPair[pair];
    for (const [, entry] of pending.entries()) {
      entry.reject(new Error(msg));
    }
    pending.clear();
    loadedPairs[pair] = false;
    workers[pair] = null;
  };

  workers[pair] = w;
  return w;
}

function callWorker(langPair, payload) {
  const pair = langPair === 'ru-en' ? 'ru-en' : 'en-ru';
  return new Promise((resolve, reject) => {
    const id = nextRequestId++;
    pendingByPair[pair].set(id, { resolve, reject });
    try {
      getWorker(pair).postMessage({ id, langPair: pair, ...payload });
    } catch (err) {
      pendingByPair[pair].delete(id);
      reject(err);
    }
  });
}

export const translationService = {
  lastInitError: null,

  /**
   * Check if a specific translation model is loaded in Worker WASM RAM
   */
  isModelLoaded(langPair = 'en-ru') {
    return !!loadedPairs[langPair === 'ru-en' ? 'ru-en' : 'en-ru'];
  },

  /**
   * Fast synchronous check from memory flags or localStorage
   */
  isModelInstalledSync(langPair = 'en-ru') {
    const pair = langPair === 'ru-en' ? 'ru-en' : 'en-ru';
    if (installedMemory[pair] || loadedPairs[pair]) return true;
    const key = pair === 'ru-en' ? 'translation_bergamot_ru_en_installed' : 'translation_bergamot_en_ru_installed';
    return safeGetStorage(key) === 'true';
  },

  /**
   * Lightweight check: verifies bundled local Bergamot model files or Tauri disk
   * @param {'en-ru' | 'ru-en'} langPair
   * @returns {Promise<boolean>}
   */
  async checkInstalled(langPair = 'en-ru') {
    const pair = langPair === 'ru-en' ? 'ru-en' : 'en-ru';
    if (this.isModelLoaded(pair)) return true;
    if (this.isModelInstalledSync(pair)) return true;

    const folder = pair === 'ru-en' ? 'ruen' : 'enru';
    const vocabFile = pair === 'ru-en' ? 'vocab.ruen.spm' : 'vocab.enru.spm';
    const key = pair === 'ru-en' ? 'translation_bergamot_ru_en_installed' : 'translation_bergamot_en_ru_installed';

    // 1. Check bundled web assets (served directly from src/models/bergamot/)
    for (const prefix of ['./models/bergamot/', '/models/bergamot/', 'models/bergamot/']) {
      try {
        const res = await fetch(`${prefix}${folder}/${vocabFile}`, { method: 'GET' });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (res.ok && !ct.includes('text/html')) {
          installedMemory[pair] = true;
          safeSetStorage(key, 'true');
          console.log(`[Translation] Detected local Firefox Translations (Bergamot) model at ${prefix}${folder}`);
          return true;
        }
      } catch {
        // Continue checking
      }
    }

    // 2. Check Tauri disk status
    if (window.__TAURI_INTERNALS__?.invoke) {
      try {
        const exists = await window.__TAURI_INTERNALS__.invoke('check_local_model_exists', { langPair: pair });
        if (exists) {
          installedMemory[pair] = true;
          safeSetStorage(key, 'true');
          return true;
        }
      } catch (e) {
        console.warn('[Translation] check_local_model_exists error:', e);
      }
    }

    return false;
  },

  isModelInitializing(langPair = null) {
    if (langPair) return !!initPromises[langPair];
    return !!(initPromises['en-ru'] || initPromises['ru-en']);
  },

  /**
   * Detect language direction based on Cyrillic character presence
   * @param {string} text
   * @returns {'en-ru' | 'ru-en'}
   */
  detectDirection(text) {
    const hasCyrillic = /[а-яёА-ЯЁ]/.test(text || '');
    return hasCyrillic ? 'ru-en' : 'en-ru';
  },

  /**
   * Initialize the Bergamot WASM model for the requested language pair
   * @param {boolean} showToasts
   * @param {'en-ru' | 'ru-en'} langPair
   */
  async init(showToasts = true, langPair = 'en-ru') {
    const pair = langPair === 'ru-en' ? 'ru-en' : 'en-ru';
    if (loadedPairs[pair]) return true;
    if (initPromises[pair]) return initPromises[pair];

    initPromises[pair] = (async () => {
      try {
        this.lastInitError = null;
        console.log(`[Translation] Initializing Firefox Translations (Bergamot v2.1) for ${pair}...`);

        if (showToasts && window.showToast) {
          window.showToast('Translation: Loading Firefox Translations model...', 'info');
        }

        await callWorker(pair, { type: 'init' });

        loadedPairs[pair] = true;
        installedMemory[pair] = true;
        const key = pair === 'ru-en' ? 'translation_bergamot_ru_en_installed' : 'translation_bergamot_en_ru_installed';
        safeSetStorage(key, 'true');

        console.log(`[Translation] Bergamot model (${pair}) loaded and ready.`);
        window.dispatchEvent(new CustomEvent('translation-model-status-changed', {
          detail: { langPair: pair, status: 'ready' },
        }));

        if (showToasts && window.showToast) {
          window.showToast('Translation: Offline model ready!', 'success');
        }
        return true;
      } catch (err) {
        console.error(`[Translation] Bergamot initialization failed for ${pair}:`, err);
        const errMsg = (err && typeof err === 'object')
          ? (err.message || err.toString())
          : String(err || 'Unknown error');
        this.lastInitError = new Error(errMsg);
        if (showToasts && window.showToast) {
          window.showToast(`Translation: ${errMsg.substring(0, 90)}`, 'error');
        }
        return false;
      } finally {
        initPromises[pair] = null;
      }
    })();

    return initPromises[pair];
  },

  /**
   * Translate text locally on CPU via Mozilla Firefox Translations (Bergamot WASM)
   * @param {string} text
   * @param {string} [direction] 'en-ru' or 'ru-en', auto-detected if omitted
   * @returns {Promise<{ translation: string, direction: string }>}
   */
  async translate(text, direction = null) {
    const trimmed = (text || '').trim();
    if (!trimmed) {
      return { translation: '', direction: 'en-ru' };
    }

    const dir = direction || this.detectDirection(trimmed);
    if (!loadedPairs[dir]) {
      const ok = await this.init(false, dir);
      if (!ok) {
        const errDetail = this.lastInitError?.message || 'Model initialization failed';
        throw new Error(errDetail);
      }
    }

    const res = await callWorker(dir, {
      type: 'translate',
      text: trimmed,
    });

    return {
      translation: (res?.translation || '').trim(),
      direction: dir,
    };
  },
};
