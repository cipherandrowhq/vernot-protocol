create table public.vernot_records (
  id text primary key, tool text not null, record jsonb not null, created_at timestamptz not null default now()
);
create table public.vernot_days (day date primary key, total numeric not null default 0);
alter table public.vernot_records enable row level security;
alter table public.vernot_days enable row level security;
revoke all on public.vernot_records, public.vernot_days from anon, authenticated;
grant all on public.vernot_records, public.vernot_days to service_role;

create function public.vernot_spend(p_amount numeric, p_limit numeric) returns boolean
language plpgsql security definer set search_path = '' as $$
declare today date := (now() at time zone 'utc')::date;
begin
  if p_amount is null or p_limit is null or p_amount < 0 then return false; end if;
  insert into public.vernot_days (day) values (today) on conflict do nothing;
  update public.vernot_days set total = total + p_amount where day = today and total + p_amount <= p_limit;
  return found;
end $$;
revoke all on function public.vernot_spend(numeric, numeric) from public, anon, authenticated;
grant execute on function public.vernot_spend(numeric, numeric) to service_role;
