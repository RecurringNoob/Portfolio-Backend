/**
 * src/schemas/config.js
 * Zod schema for GET /config response.
 */

import { z } from 'zod';

export const ConfigResponseSchema = z.object({
  name:     z.string(),
  headline: z.string(),
  greeting: z.string(),
  theme:    z.object({ primaryColor: z.string() }).optional(),
});

/**
 * src/schemas/manifest.js
 * Zod schema for GET /manifest response.
 */
export const ManifestResponseSchema = z.object({
  profileVersion: z.string(),
  name:           z.string(),
  skills:         z.array(z.string()),
  projectCount:   z.number(),
  lastUpdated:    z.string(),    // ISO date string
});
