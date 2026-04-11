/**
 * src/schemas/common.js
 * Shared Zod types reused across all route schemas.
 */

import { z } from 'zod';

export const SessionIdSchema = z.string().uuid().nullable().optional();
export const UuidSchema      = z.string().uuid();
export const MessageSchema   = z.string().min(1).max(4000);
