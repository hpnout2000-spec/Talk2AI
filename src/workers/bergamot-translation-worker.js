/* ════════════════════════════════════════════════════════════════════
   Firefox Translations (Bergamot WASM v3.0) Web Worker
   100% Local, Offline, Uncensored CPU Neural Machine Translation
   ════════════════════════════════════════════════════════════════════ */

'use strict';

importScripts('../vendor/bergamot/bergamot-translator.js');

const MODEL_ALIGNMENTS = {
  model: 256,
  lex: 64,
  vocab: 64,
};

const MODEL_ASSETS = {
  'en-ru': {
    sourceLanguage: 'en',
    targetLanguage: 'ru',
    files: {
      model: {
        local: '../models/bergamot/enru/model.enru.intgemm.alphas.bin',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/a6257317-71eb-4ca0-83ce-279c77f7b613.bin',
      },
      lex: {
        local: '../models/bergamot/enru/lex.50.50.enru.s2t.bin',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/bec0fc43-6cb1-4e63-a37f-7f6653fdda77.bin',
      },
      vocab: {
        local: '../models/bergamot/enru/vocab.enru.spm',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/fcd0f93e-defa-4990-9592-370fb368e81d.spm',
      },
    },
  },
  'ru-en': {
    sourceLanguage: 'ru',
    targetLanguage: 'en',
    files: {
      model: {
        local: '../models/bergamot/ruen/model.ruen.intgemm.alphas.bin',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/20260901210056--9781ee2a-d15e-4fe8-893d-687193373fff--37b65106-c6cd-4ed2-a28e-3acd72725429.bin',
      },
      lex: {
        local: '../models/bergamot/ruen/lex.50.50.ruen.s2t.bin',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/20260901210100--fd808a7b-0081-427d-83a5-7043bdd97a87--215ca362-0436-495d-b89d-542187b696cb.bin',
      },
      vocab: {
        local: '../models/bergamot/ruen/vocab.ruen.spm',
        remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models/20260901210058--222363ca-4a98-48a9-9162-65acdffc2572--ba370dc8-709d-42cd-b68c-83b912bd3e38.spm',
      },
    },
  },
};

const WASM_ASSET = {
  local: '../vendor/bergamot/bergamot-translator.wasm',
  remote: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-wasm/05082c31-aee8-4249-9e01-c1865afd7520.wasm',
};

const WHITESPACE_REGEX = /^(\s*)(.*?)(\s*)$/s;

let bergamotModule = null;
let wasmInitPromise = null;
let blockingService = null;
const loadedModels = {}; // langPair -> bergamot.TranslationModel
const modelLoadPromises = {}; // langPair -> Promise

async function fetchBinaryWithFallback(localRelPath, remoteUrl) {
  const localUrl = new URL(localRelPath, self.location.href).href;

  // 1. Try local bundled asset first (instant, 100% offline)
  try {
    const res = await fetch(localUrl);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (res.ok && !ct.includes('text/html')) {
      const buf = await res.arrayBuffer();
      if (buf && buf.byteLength > 1024) {
        return buf;
      }
    }
  } catch (e) {
    // Fall through to cache / remote
  }

  // 2. Fallback to browser Cache API + official Mozilla CDN
  let cache = null;
  try {
    if (typeof caches !== 'undefined') {
      cache = await caches.open('bergamot-translations-cache');
      const cached = await cache.match(remoteUrl);
      if (cached && cached.ok) {
        return await cached.arrayBuffer();
      }
    }
  } catch (e) {
    cache = null;
  }

  const remoteRes = await fetch(remoteUrl);
  if (!remoteRes.ok) {
    throw new Error(`Failed to fetch ${localRelPath} (HTTP ${remoteRes.status})`);
  }
  const buf = await remoteRes.arrayBuffer();
  if (cache) {
    try {
      await cache.put(remoteUrl, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } }));
    } catch (e) {
      // Ignore cache quota warnings
    }
  }
  return buf;
}

async function ensureWasmInitialized() {
  if (bergamotModule && blockingService) return bergamotModule;
  if (wasmInitPromise) return wasmInitPromise;

  wasmInitPromise = (async () => {
    const wasmBinary = await fetchBinaryWithFallback(WASM_ASSET.local, WASM_ASSET.remote);

    const mod = await new Promise((resolve, reject) => {
      let instance = null;
      instance = loadBergamot({
        INITIAL_MEMORY: 41_943_040,
        wasmBinary,
        print: () => {},
        printErr: (msg) => console.warn('[Bergamot]', msg),
        onAbort: (reason) => reject(new Error(`Bergamot WASM aborted: ${reason || 'unknown'}`)),
        onRuntimeInitialized: async () => {
          await Promise.resolve();
          resolve(instance);
        },
      });
    });

    bergamotModule = mod;
    blockingService = new mod.BlockingService({ cacheSize: 2000 });
    return mod;
  })().catch((err) => {
    wasmInitPromise = null;
    throw err;
  });

  return wasmInitPromise;
}

function generateMarianConfig(entries) {
  const indent = '            ';
  let result = '\n';
  for (const [key, value] of Object.entries(entries)) {
    result += `${indent}${key}: ${value}\n`;
  }
  return result + indent;
}

function copyIntoAlignedMemory(mod, arrayBuffer, alignment) {
  const aligned = new mod.AlignedMemory(arrayBuffer.byteLength, alignment);
  aligned.getByteArrayView().set(new Uint8Array(arrayBuffer));
  return aligned;
}

async function ensureModelLoaded(langPair) {
  if (loadedModels[langPair]) return loadedModels[langPair];
  if (modelLoadPromises[langPair]) return modelLoadPromises[langPair];

  const spec = MODEL_ASSETS[langPair];
  if (!spec) {
    throw new Error(`Unsupported language pair: ${langPair}`);
  }

  modelLoadPromises[langPair] = (async () => {
    const [mod, modelBuf, lexBuf, vocabBuf] = await Promise.all([
      ensureWasmInitialized(),
      fetchBinaryWithFallback(spec.files.model.local, spec.files.model.remote),
      fetchBinaryWithFallback(spec.files.lex.local, spec.files.lex.remote),
      fetchBinaryWithFallback(spec.files.vocab.local, spec.files.vocab.remote),
    ]);

    const modelMem = copyIntoAlignedMemory(mod, modelBuf, MODEL_ALIGNMENTS.model);
    const lexMem = copyIntoAlignedMemory(mod, lexBuf, MODEL_ALIGNMENTS.lex);
    const vocabMem = copyIntoAlignedMemory(mod, vocabBuf, MODEL_ALIGNMENTS.vocab);

    const vocabList = new mod.AlignedMemoryList();
    vocabList.push_back(vocabMem);

    const config = generateMarianConfig({
      'beam-size': '4',
      normalize: '1.0',
      'word-penalty': '0',
      'max-length-break': '128',
      'mini-batch-words': '1024',
      workspace: '128',
      'max-length-factor': '2.0',
      'skip-cost': 'true',
      'cpu-threads': '0',
      quiet: 'true',
      'quiet-translation': 'true',
      'gemm-precision': 'int8shiftAlphaAll',
      alignment: 'soft',
    });

    const translationModel = new mod.TranslationModel(
      spec.sourceLanguage,
      spec.targetLanguage,
      config,
      modelMem,
      lexMem,
      vocabList,
      null
    );

    loadedModels[langPair] = translationModel;
    return translationModel;
  })().finally(() => {
    delete modelLoadPromises[langPair];
  });

  return modelLoadPromises[langPair];
}

async function translateText(text, langPair) {
  const model = await ensureModelLoaded(langPair);
  const mod = bergamotModule;

  // Split by newlines so paragraph formatting & line breaks are preserved accurately
  const lines = String(text || '').split('\n');
  const lineMeta = [];
  const messages = new mod.VectorString();
  const options = new mod.VectorResponseOptions();
  let responses = null;

  try {
    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const match = rawLine.match(WHITESPACE_REGEX);
      const lead = match ? match[1] : '';
      const core = match ? match[2] : rawLine.trim();
      const trail = match ? match[3] : '';

      if (core.length > 0) {
        const msgIndex = messages.size();
        messages.push_back(core);
        options.push_back({
          qualityScores: false,
          alignment: false,
          html: false,
        });
        lineMeta.push({ isEmpty: false, lead, trail, msgIndex });
      } else {
        lineMeta.push({ isEmpty: true, raw: rawLine });
      }
    }

    if (messages.size() === 0) {
      return '';
    }

    responses = blockingService.translate(model, messages, options);

    const outLines = lineMeta.map((meta) => {
      if (meta.isEmpty) return meta.raw;
      const resp = responses.get(meta.msgIndex);
      const translatedCore = resp.getTranslatedText();
      return `${meta.lead}${translatedCore}${meta.trail}`;
    });

    return outLines.join('\n').trim();
  } finally {
    try { messages?.delete(); } catch {}
    try { options?.delete(); } catch {}
    try { responses?.delete(); } catch {}
  }
}

self.onmessage = async (event) => {
  const { id, type, langPair, text } = event.data || {};
  try {
    if (type === 'init') {
      await ensureModelLoaded(langPair || 'en-ru');
      self.postMessage({ id, ok: true });
    } else if (type === 'translate') {
      const translation = await translateText(text, langPair || 'en-ru');
      self.postMessage({ id, ok: true, translation });
    } else {
      throw new Error(`Unknown worker message type: ${type}`);
    }
  } catch (err) {
    const message = (err && typeof err === 'object') ? (err.message || err.toString()) : String(err || 'Unknown error');
    self.postMessage({ id, ok: false, error: message });
  }
};
