-- Personal API keys for the MCP endpoint (C156). Only the SHA-256 of a key is stored: the plaintext is shown once,
-- when it is created, and never again. A key authenticates MCP calls as its owner, so it dies with the owner.
create table public.api_keys (
  id uuid primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  -- The first characters of the key, so the library can tell keys apart. Not enough to use one.
  prefix text not null check (char_length(prefix) <= 32),
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

-- The library lists one user's active keys, and the cap counts them.
create index api_keys_user_active_idx on public.api_keys (user_id, created_at desc) where revoked_at is null;

-- Deny by default, as 0011 does for every other table.
alter table public.api_keys enable row level security;
revoke all on public.api_keys from anon, authenticated;

-- One round trip per MCP call: the owner of an ACTIVE key with this hash, or null. last_used_at moves at most hourly,
-- so a busy key is one write an hour, not one per call.
create function public.resolve_api_key(p_hash text)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_user uuid;
begin
  update public.api_keys
     set last_used_at = now()
   where key_hash = p_hash
     and revoked_at is null
     and (last_used_at is null or last_used_at < now() - interval '1 hour')
  returning user_id into v_user;
  if v_user is null then
    select user_id into v_user from public.api_keys where key_hash = p_hash and revoked_at is null;
  end if;
  return v_user;
end;
$$;

revoke all on function public.resolve_api_key(text) from public, anon, authenticated;
grant execute on function public.resolve_api_key(text) to service_role;
