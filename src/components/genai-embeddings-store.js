/* ════════════════════════════════════════════════════════════════════
   GenAI Embeddings Store — RAG Vector Database & Search
   ════════════════════════════════════════════════════════════════════ */

import { pipeline, env } from '../vendor/transformers.js';

// Shared promise queue to serialize `env` mutations & pipeline loading across
// Transformers.js consumers (embeddings + translation) without race conditions.
function runWithTransformersEnvLock(fn) {
  const prev = globalThis.__vibeTransformersEnvLock || Promise.resolve();
  const next = prev.then(fn, fn);
  globalThis.__vibeTransformersEnvLock = next.catch(() => {});
  return next;
}

// Guard env.fetch against Tauri/SPA servers returning HTTP 200 index.html for missing model assets
function ensureSafeTransformersFetch() {
  if (globalThis.__vibeSafeTransformersFetchInstalled) return;
  const rawFetch = (typeof env.fetch === 'function' ? env.fetch : globalThis.fetch?.bind(globalThis));
  if (!rawFetch) return;
  globalThis.__vibeSafeTransformersFetchInstalled = true;
  env.fetch = async (input, init) => {
    const res = await rawFetch(input, init);
    const url = typeof input === 'string' ? input : (input?.url || '');
    const ct = (res.headers?.get?.('content-type') || '').toLowerCase();
    // Model configs, tokenizers, ONNX weights, and WASM/MJS binaries are never HTML
    if (res.ok && ct.includes('text/html') && /(\/models\/|\/vendor\/|\.(json|onnx|wasm|mjs|model|txt|jinja)(\?|$))/i.test(url)) {
      return new Response(null, { status: 404, statusText: 'Not Found (HTML fallback rejected)' });
    }
    return res;
  };
}

// Self-heal only invalid text/html entries inside the Transformers.js HTTP cache (never touches user saves/IndexedDB)
async function purgePoisonedHtmlModelCache(modelId) {
  if (typeof caches === 'undefined') return;
  try {
    const cache = await caches.open(env.cacheKey || 'transformers-cache');
    const keys = await cache.keys();
    for (const req of keys) {
      if (!req.url.includes(modelId)) continue;
      const cached = await cache.match(req);
      if (!cached) continue;
      const ct = (cached.headers?.get?.('content-type') || '').toLowerCase();
      if (ct.includes('text/html')) {
        console.warn('[Embeddings] Purging corrupted HTML cache entry:', req.url);
        await cache.delete(req);
      }
    }
  } catch (err) {
    console.warn('[Embeddings] Cache inspection skipped:', err);
  }
}

function configureEmbeddingsEnv() {
  const origin = (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null')
    ? window.location.origin
    : '';
  const vendorBase = origin ? `${origin}/vendor/` : './vendor/';

  ensureSafeTransformersFetch();

  // Always load multilingual-e5-small directly from HuggingFace Hub (browser-cached).
  // Use an isolated localModelPath so checkCachedResource() never picks up stale /models/ HTML cache entries.
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.localModelPath = '/__remote_only__/';
  env.remoteHost = 'https://huggingface.co/';

  // Configure local ONNX WASM paths without clobbering blob URLs already created by ensureWasmLoaded()
  if (env.backends?.onnx?.wasm) {
    env.backends.onnx.wasm.proxy = false;
    const currentPaths = env.backends.onnx.wasm.wasmPaths;
    const hasBlobMjs = currentPaths && typeof currentPaths === 'object' && String(currentPaths.mjs || '').startsWith('blob:');
    if (!hasBlobMjs) {
      env.backends.onnx.wasm.wasmPaths = {
        mjs: `${vendorBase}ort-wasm-simd-threaded.asyncify.mjs`,
        wasm: `${vendorBase}ort-wasm-simd-threaded.asyncify.wasm`
      };
    }
  }
}

// We upgrade to E5 which is much more advanced for multilingual tasks
const MODEL_NAME = 'Xenova/multilingual-e5-small';
const DB_NAME = 'genai_embeddings_db';
const STORE_NAME = 'vectors';

let extractorPipeline = null;
let db = null;
let openDbPromise = null;
let isInitializing = false;
let initPromise = null;

// ─── IndexedDB Setup ────────────────────────────────────────────────

function openDB() {
  if (db) return Promise.resolve(db);
  if (openDbPromise) return openDbPromise;
  openDbPromise = new Promise((resolve, reject) => {
    // Increment version to 2 to flush old vectors (incompatible models)
    const request = window.indexedDB.open(DB_NAME, 2);
    
    request.onerror = (e) => {
      openDbPromise = null;
      reject(e.target.error);
    };
    request.onsuccess = (e) => {
      db = e.target.result;
      openDbPromise = null;
      resolve(db);
    };
    request.onupgradeneeded = (e) => {
      const database = e.target.result;
      if (database.objectStoreNames.contains(STORE_NAME)) {
        database.deleteObjectStore(STORE_NAME);
      }
      const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
      store.createIndex('session_id', 'session_id', { unique: false });
    };
  });
  return openDbPromise;
}

async function putVector(record) {
  const database = await openDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function getVectorsBySession(sessionId) {
  const database = await openDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('session_id');
    const req = index.getAll(IDBKeyRange.only(sessionId));
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function deleteVector(id) {
  const database = await openDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function getAllVectors() {
  const database = await openDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

// ─── Math & Hashing ─────────────────────────────────────────────────

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dotProduct = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dotProduct += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
}

function computeHash(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0; // Convert to 32bit integer
  }
  return hash.toString(16);
}

// ─── Core Logic ─────────────────────────────────────────────────────

export const genaiEmbeddingsStore = {
  lastInitError: null,
  
  async init(showToasts = true) {
    if (extractorPipeline) return true;
    if (initPromise) return initPromise;

    isInitializing = true;
    initPromise = (async () => {
      try {
        this.lastInitError = null;
        await openDB();
        console.log('[Embeddings] Downloading/Loading model:', MODEL_NAME);
        if (showToasts && window.showToast) {
          window.showToast('Smart Context: Downloading advanced search model (~118 MB)... This will take a moment on first run.', 'info');
        }
        // Serialize env configuration + model loading so translation-service cannot clobber remoteHost/allowLocalModels
        extractorPipeline = await runWithTransformersEnvLock(async () => {
          configureEmbeddingsEnv();
          await purgePoisonedHtmlModelCache(MODEL_NAME);
          return await pipeline('feature-extraction', MODEL_NAME, {
            dtype: 'q8',
            device: 'wasm'
          });
        });
        console.log('[Embeddings] Model loaded successfully.');
        try {
          localStorage.setItem('smart_context_model_installed', 'true');
        } catch (storageErr) {
          console.warn('[Embeddings] Could not persist smart_context_model_installed flag:', storageErr);
        }

        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('rag-model-status-changed', {
            detail: { status: 'ready' }
          }));
        }
        
        if (showToasts && window.showToast) {
          window.showToast('Smart Context: Model loaded successfully!', 'success');
        }
        return true;
      } catch (e) {
        this.lastInitError = e;
        const errMsg = (e && typeof e === 'object') ? (e.message || e.toString()) : String(e || 'Unknown error');
        console.error('[Embeddings] Initialization failed:', e);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('rag-model-status-changed', {
            detail: { status: 'error', error: errMsg }
          }));
        }
        if (showToasts && window.showToast) {
          window.showToast(`Smart Context: Failed to load model (${errMsg.substring(0, 90)})`, 'error');
        }
        return false;
      } finally {
        isInitializing = false;
        initPromise = null;
      }
    })();

    return initPromise;
  },

  async getVector(text, isQuery = false) {
    if (!extractorPipeline) await this.init(false);
    if (!extractorPipeline) throw new Error('Embeddings pipeline not initialized');

    const rawText = String(text ?? '').trim();
    // E5 models require 'query: ' or 'passage: ' prefixes
    const prefix = isQuery ? 'query: ' : 'passage: ';
    const formattedText = rawText.startsWith('query:') || rawText.startsWith('passage:') ? rawText : prefix + rawText;

    // Run the text through the model
    const output = await extractorPipeline(formattedText, { pooling: 'mean', normalize: true });
    // Convert Tensor to standard JS Array
    return Array.from(output.data);
  },

  /**
   * Saves or updates chunks for a session using hashing for invalidation.
   * @param {string} sessionId
   * @param {string[]} chunkTexts Array of raw text summaries
   */
  async saveSessionChunks(sessionId, chunkTexts) {
    if (!await this.init()) return;

    const strSessionId = String(sessionId);
    // Load existing chunks for this session
    const existing = await getVectorsBySession(strSessionId);
    const existingMap = new Map();
    existing.forEach(rec => existingMap.set(rec.id, rec));

    const processedIds = new Set();

    for (let i = 0; i < chunkTexts.length; i++) {
      const text = chunkTexts[i];
      if (!text || typeof text !== 'string' || !text.trim()) continue;
      const hash = computeHash(text);
      const id = `${strSessionId}_${i}`;
      processedIds.add(id);

      const existingRecord = existingMap.get(id);

      // Check if unchanged
      if (existingRecord && existingRecord.text_hash === hash) {
        // No change, skip vectorization
        continue;
      }

      // Changed or New
      try {
        console.log(`[Embeddings] Vectorizing chunk ${i} for session ${strSessionId}...`);
        const embedding = await this.getVector(text, false);
        
        await putVector({
          id,
          session_id: strSessionId,
          chunk_index: i,
          text_hash: hash,
          embedding,
          text
        });
      } catch (e) {
        console.error(`[Embeddings] Failed to vectorize chunk ${i}:`, e);
      }
    }

    // Cleanup removed chunks (if chat got shorter somehow)
    for (const [id, rec] of existingMap.entries()) {
      if (!processedIds.has(id)) {
        console.log(`[Embeddings] Removing orphaned chunk ${id}...`);
        await deleteVector(id);
      }
    }
  },

  /**
   * Retrieves relevant chunks using cosine similarity and diversity rules.
   * @param {string} queryText The user's query with context window
   * @param {object} options { topK, threshold, maxPerSession, excludeSessionId }
   */
  async search(queryText, options = {}) {
    const topK = options.topK ?? 3;
    const threshold = options.threshold ?? 0.6;
    const maxPerSession = options.maxPerSession ?? 2;
    const excludeSessionId = options.excludeSessionId;

    // If model is not loaded and not initializing, try to load it.
    // If it's already initializing (background pre-load), init() will wait for it.
    // Pass false to not spam toasts during search
    if (!await this.init(false)) return [];

    let queryVector;
    try {
      queryVector = await this.getVector(queryText, true); // use 'query: '
    } catch (e) {
      console.error('[Embeddings] Failed to vectorize query:', e);
      return [];
    }

    const allVectors = await getAllVectors();
    if (allVectors.length === 0) return [];

    // Calculate similarities
    const scored = allVectors
      .filter(rec => rec && rec.embedding && rec.embedding.length > 0)
      .map(rec => ({
        ...rec,
        score: cosineSimilarity(queryVector, rec.embedding)
      }));

    // Sort descending by score
    scored.sort((a, b) => b.score - a.score);

    // Filter, Deduplicate and Pick Top K
    const results = [];
    const sessionCounts = {};
    const excludeStr = excludeSessionId != null ? String(excludeSessionId) : null;

    for (const rec of scored) {
      if (excludeStr !== null && String(rec.session_id) === excludeStr) continue;
      
      if (results.length >= topK) break;
      if (rec.score < threshold) continue;

      const sid = String(rec.session_id);
      if (!sessionCounts[sid]) sessionCounts[sid] = 0;
      
      // Diversity check
      if (sessionCounts[sid] >= maxPerSession) {
        continue;
      }

      results.push(rec);
      sessionCounts[sid]++;
    }

    return results;
  },

  /**
   * Remove all vectors for a given session (e.g., when a chat is deleted or removed from Smart Context)
   */
  async removeSession(sessionId) {
    try {
      await openDB();
    } catch (e) {
      console.error('[Embeddings] Failed to open DB for removeSession:', e);
      return;
    }
    const strId = String(sessionId);
    const existingStr = await getVectorsBySession(strId);
    let existingNum = [];
    const numId = Number(sessionId);
    if (!isNaN(numId) && String(numId) === strId) {
      existingNum = await getVectorsBySession(numId);
    }
    const all = [...existingStr, ...existingNum];
    for (const rec of all) {
      await deleteVector(rec.id);
    }
  },

  isModelLoaded() {
    return !!extractorPipeline;
  },

  isModelInitializing() {
    return isInitializing;
  },

  /**
   * Returns the number of vectors in the store (cheap count, no model needed)
   */
  async getVectorCount() {
    try {
      const allVecs = await getAllVectors();
      return allVecs.length;
    } catch (e) {
      return 0;
    }
  },

  /**
   * Migrate existing summaries from localStorage into the vector database
   */
  async migrateExistingSummaries(sessions) {
    try {
      const sessionsWithSummaries = (sessions || []).filter(s => s.summary && s.summary.trim().length > 0 && !s.smart_context_disabled);
      if (sessionsWithSummaries.length === 0) {
        console.log('[Embeddings] No existing summaries found to index.');
        return;
      }

      const allVectors = await getAllVectors();
      const existingSessionIds = new Set(allVectors.map(v => String(v.session_id)));
      const missing = sessionsWithSummaries.filter(s => !existingSessionIds.has(String(s.id)));

      if (missing.length === 0) {
        console.log('[Embeddings] All session summaries are already indexed in vector DB.');
        return;
      }

      console.log(`[Embeddings] Found ${missing.length} unindexed session summaries. Initializing model...`);
      if (window.showToast) {
        window.showToast(`Smart Context: Indexing ${missing.length} chats into RAG database...`, 'info');
      }

      if (!await this.init(true)) {
        console.error('[Embeddings] Cannot migrate: Model initialization failed');
        return;
      }

      for (let i = 0; i < missing.length; i++) {
        const session = missing[i];
        console.log(`[Embeddings] Indexing (${i + 1}/${missing.length}): ${session.title || session.id}`);
        const chunks = (session.summary_chunks && session.summary_chunks.length > 0)
          ? (session.summary_chunks.length > 1 && session.summary ? [...session.summary_chunks, session.summary] : session.summary_chunks)
          : (session.summary ? [session.summary] : []);
        if (chunks.length > 0) {
          await this.saveSessionChunks(session.id, chunks);
        }
      }
      
      console.log('[Embeddings] Migration complete.');
      if (window.showToast) {
        window.showToast(`Smart Context: ${missing.length} chats added to RAG successfully!`, 'success');
      }
    } catch (e) {
      console.error('[Embeddings] Failed to migrate existing summaries:', e);
    }
  },

  /**
   * Re-index all saved summaries from scratch
   */
  async reindexAllSummaries(sessions) {
    const sessionsWithSummaries = (sessions || []).filter(s => s.summary && s.summary.trim().length > 0 && !s.smart_context_disabled);
    if (sessionsWithSummaries.length === 0) {
      if (window.showToast) {
        window.showToast('Smart Context: No chat summaries found to index', 'info');
      }
      return;
    }

    if (window.showToast) {
      window.showToast(`Smart Context: Re-indexing ${sessionsWithSummaries.length} chat summaries...`, 'info');
    }

    if (!await this.init(true)) {
      if (window.showToast) {
        window.showToast('Smart Context: Failed to load search model', 'error');
      }
      return;
    }

    try {
      const dbInstance = await openDB();
      const tx = dbInstance.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      await new Promise((resolve, reject) => {
        const req = store.clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });

      for (let i = 0; i < sessionsWithSummaries.length; i++) {
        const session = sessionsWithSummaries[i];
        console.log(`[Embeddings] Re-indexing (${i + 1}/${sessionsWithSummaries.length}): ${session.title || session.id}`);
        const chunks = (session.summary_chunks && session.summary_chunks.length > 0)
          ? (session.summary_chunks.length > 1 && session.summary ? [...session.summary_chunks, session.summary] : session.summary_chunks)
          : (session.summary ? [session.summary] : []);
        if (chunks.length > 0) {
          await this.saveSessionChunks(session.id, chunks);
        }
      }

      if (window.showToast) {
        window.showToast(`Smart Context: Re-indexed ${sessionsWithSummaries.length} chat summaries successfully!`, 'success');
      }
    } catch (e) {
      console.error('[Embeddings] Re-index failed:', e);
      if (window.showToast) {
        window.showToast('Smart Context: Re-indexing failed', 'error');
      }
    }
  }
};
