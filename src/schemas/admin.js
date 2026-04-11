/**
 * src/schemas/admin.js
 * Zod schemas for admin-protected routes.
 * Used in src/middleware/auth.js and any /student/* or /admin/* routes.
 */

import { z } from 'zod';

/** Authorization header shape for admin routes */
export const AdminAuthHeaderSchema = z.object({
  authorization: z.string().startsWith('Bearer '),
});
