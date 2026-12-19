// Test-project-only Edge Function. Authorization is verified against Auth in the handler.
import jpeg from 'npm:jpeg-js@0.4.4';
import png from 'npm:pngjs@6.0.0';
import { createHandler } from './handler.mjs';

Deno.serve(createHandler({
  url: Deno.env.get('SUPABASE_URL'),
  publicKey: Deno.env.get('SUPABASE_ANON_KEY'),
  serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  jpeg,
  PNG: png.PNG,
}));
