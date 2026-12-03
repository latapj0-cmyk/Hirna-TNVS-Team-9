-- Restores the live function as inspected on 2026-12-03 and its execute privilege. The trigger was not changed.
-- Valid for that project only: on a database built from schema.sql this installs the live version instead.
begin;

create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role, is_active)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), new.email, 'operational_dispatcher', false)
  on conflict (id) do nothing;
  return new;
end;
$$;

grant execute on function public.handle_new_auth_user() to public;

commit;
