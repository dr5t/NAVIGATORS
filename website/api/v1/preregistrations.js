import { neon } from '@neondatabase/serverless';
import { createHandler } from '../../server/registration.js';

export default createHandler(() => neon(process.env.DATABASE_URL, {
  fetchOptions: { signal: AbortSignal.timeout(10000) }
}));
