/**
 * src/utils/hash.js
 * SHA-256 hashing utilities.
 * Used for: profile version tracking, cache keys, chunk deduplication.
 */

import { createHash } from 'crypto';
import { readFile } from 'fs/promises';

/**
 * Returns a SHA-256 hex digest of the given string content.
 * @param {string} content
 * @returns {string} 64-char hex string
 */
export function sha256(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Returns a SHA-256 hex digest of a file's contents.
 * @param {string} filePath - Absolute or relative path to file
 * @returns {Promise<string>} 64-char hex string
 */
export async function hashFile(filePath) {
  const content = await readFile(filePath, 'utf8');
  return sha256(content);
}

/**
 * Returns the first N characters of a hash for use in cache keys.
 * Default is 8 chars (sufficient uniqueness for non-security use cases).
 * @param {string} hash - Full SHA-256 hex string
 * @param {number} [length=8]
 * @returns {string}
 */
export function shortHash(hash, length = 8) {
  return hash.slice(0, length);
}

/**
 * Hashes a JavaScript object (JSON-serialized, keys sorted for determinism).
 * Used for deduplication of JD parse results and RAG chunks.
 * @param {object} obj
 * @returns {string} 64-char hex string
 */
export function hashObject(obj) {
  const sorted = JSON.stringify(obj, Object.keys(obj).sort());
  return sha256(sorted);
}
