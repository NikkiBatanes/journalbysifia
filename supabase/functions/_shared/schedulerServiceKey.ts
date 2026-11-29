export function schedulerServiceKey(): string {
  const named = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (named) {
    const key = JSON.parse(named)?.default;
    if (typeof key === 'string' && key.startsWith('sb_secret_')) return key;
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}
