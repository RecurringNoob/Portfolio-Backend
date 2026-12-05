/**
 * src/context.js
 * Profile context compiler.
 *
 * Responsibilities:
 *  1. Parse profile.json
 *  2. Build XML-tagged context string (via utils/xml.js)
 *  3. Write SHA-256 hash to .profile.version (change detection across restarts)
 *  4. Expose getCompiledContext() and buildContextForQuery() for chat pipeline
 *  5. Watch profile.json for changes via chokidar (auto-recompile + RAG re-ingest)
 *
 * See Section 2.1 and Section 4.1 of the design document.
 */

import { readFile, writeFile } from 'fs/promises';
import { resolve } from 'path';
import chokidar from 'chokidar';
import { buildProfileXml } from './utils/xml.js';
import { reorderSections } from './utils/relevance.js';
import { sha256 } from './utils/hash.js';
import config from './config.js';

// ── Constants ─────────────────────────────────────────────────────────────
const PROFILE_PATH = resolve('./profile.json');
const VERSION_PATH = resolve('./.profile.version');

// ── Module State ──────────────────────────────────────────────────────────
/** @type {object|null} Parsed profile.json */
let _profile = null;

/** @type {{ sections: Record<string, string>, fullXml: string }|null} */
let _compiled = null;

/** @type {string|null} SHA-256 hex of current profile.json */
let _profileVersion = null;

/** @type {boolean} True while a compile or RAG ingest is in progress */
let _compiling = false;

// ── Startup Initialization ─────────────────────────────────────────────────

/**
 * Loads and compiles profile.json. Writes .profile.version.
 * Called once at server startup (before accepting requests).
 * On subsequent calls (chokidar trigger), recompiles in-memory state.
 *
 * @param {object} [fieldOverrides={}] - Optional privacy overrides (not used for compilation cache)
 * @returns {Promise<void>}
 */
export async function initContext(fieldOverrides = {}) {
  if (_compiling) return; // Prevent concurrent compiles
  _compiling = true;

  try {
    const raw = await readFile(PROFILE_PATH, 'utf8');
    _profile = JSON.parse(raw);

    const newHash = sha256(raw);

    // Detect if profile changed since last run (restart-safe via .profile.version)
    if (_profileVersion !== newHash) {
      _profileVersion = newHash;
      await writeFile(VERSION_PATH, newHash, 'utf8');

      // If RAG mode is active, trigger incremental re-ingest.
      // Dynamic import avoids loading Pinecone SDK in full_context mode.
      if (config.RETRIEVAL_MODE === 'rag') {
        try {
          const { ingestIncremental } = await import('./rag/ingest.js');
          await ingestIncremental(_profile);
          console.log('[context] RAG incremental re-ingest complete');
        } catch (err) {
          console.error('[context] RAG ingest failed — continuing with full-context:', err.message);
        }
      }
    }

    // Compile XML (without field overrides — default view used for caching)
    _compiled = buildProfileXml(_profile);

    console.log(`[context] Profile compiled — version ${_profileVersion.slice(0, 8)}`);
  } catch (err) {
    console.error('[context] Failed to compile profile.json:', err.message);
    throw err;
  } finally {
    _compiling = false;
  }
}

// ── Public Accessors ───────────────────────────────────────────────────────

/**
 * Returns the cached compiled context.
 * Throws if initContext() has not been called.
 * @returns {{ sections: Record<string, string>, fullXml: string }}
 */
export function getCompiledContext() {
  if (!_compiled) throw new Error('[context] Context not initialised. Call initContext() first.');
  return _compiled;
}

/**
 * Returns the parsed profile.json object.
 * @returns {object}
 */
export function getProfile() {
  if (!_profile) throw new Error('[context] Profile not loaded. Call initContext() first.');
  return _profile;
}

/**
 * Returns the current profile version hash (from .profile.version).
 * @returns {string}
 */
export function getProfileVersion() {
  if (!_profileVersion) throw new Error('[context] Profile version not set. Call initContext() first.');
  return _profileVersion;
}

/**
 * Builds a per-query context string with relevance-reordered sections.
 * Applies per-token fieldOverrides before building the XML (PII control).
 *
 * Returns the two blocks used in the LLM prompt:
 *   <most_relevant> — sections scoring >= threshold, sorted by score
 *   <full_profile>  — all sections in standard order
 *
 * @param {string} query - Raw user query
 * @param {object} [fieldOverrides={}] - Per-token privacy overrides
 * @returns {{
 *   mostRelevant: string,
 *   fullProfile: string,
 *   scores: Record<string, number>,
 *   profileVersion: string
 * }}
 */
export function buildContextForQuery(query, fieldOverrides = {}) {
  if (!_profile) throw new Error('[context] Profile not loaded.');

  // Apply field overrides before building XML (controls PII visibility)
  const { sections } = buildProfileXml(_profile, fieldOverrides);

  const { mostRelevant, otherSections, fullProfile, scores } = reorderSections(
    sections,
    query,
    config.RELEVANCE_THRESHOLD,
  );

  return { mostRelevant, otherSections, fullProfile, scores, profileVersion: _profileVersion };
}

/**
 * The profile as the model is allowed to see it for this request: hidden fields (GPA unless
 * includeGpa) are removed. Guardrails must check answers against THIS, not the raw file,
 * otherwise a number the model was never shown (e.g. the GPA) could be accepted as "in the
 * profile" and leak a field the owner chose to hide.
 *
 * @param {object} [fieldOverrides={}]
 * @returns {object}
 */
export function getVisibleProfile(fieldOverrides = {}) {
  if (!_profile) throw new Error('[context] Profile not loaded.');
  const prefs = { ..._profile.defaultSharePreferences, ...fieldOverrides };
  const visible = structuredClone(_profile);
  if (!prefs.includeGpa && visible.education) delete visible.education.gpa;
  return visible;
}

/**
 * Returns the full XML profile string, optionally with field overrides.
 * Used by student routes (no recruiter privacy restrictions).
 * @param {object} [fieldOverrides={}]
 * @returns {string}
 */
export function getFullProfileXml(fieldOverrides = {}) {
  if (!_profile) throw new Error('[context] Profile not loaded.');
  const { fullXml } = buildProfileXml(_profile, fieldOverrides);
  return fullXml;
}

// ── File Watcher ──────────────────────────────────────────────────────────
/**
 * Starts the chokidar file watcher on profile.json.
 * On change: recompiles XML context + (in RAG mode) incremental Pinecone re-ingest.
 * Called once at server startup.
 */
export function startProfileWatcher() {
  // Do not start watcher in test environment
  if (process.env.NODE_ENV === 'test') return;

  const watcher = chokidar.watch(PROFILE_PATH, {
    persistent: true,
    ignoreInitial: true, // Don't fire on startup (initContext() already ran)
    awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
  });

  watcher.on('change', async () => {
    console.log('[context] profile.json changed — recompiling...');
    try {
      await initContext();
      console.log('[context] Recompile complete');
    } catch (err) {
      console.error('[context] Recompile failed:', err.message);
    }
  });

  watcher.on('error', (err) => {
    console.error('[context] Watcher error:', err.message);
  });

  return watcher;
}
