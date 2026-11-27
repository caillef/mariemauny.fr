create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  service text not null,
  start_at timestamptz not null unique,
  end_at timestamptz not null,
  prenom text not null,
  email text not null,
  tel text not null,
  ville text not null default '',
  message text not null default '',
  consent_text text not null,
  consent_at timestamptz not null,
  idempotency_key text not null unique,
  mail_error text,
  reminder_sent_at timestamptz,
  reminder_skipped boolean not null default false,
  reminder_error text,
  created_at timestamptz not null
);

create table if not exists extra_slots (start_at timestamptz primary key);
create table if not exists blocks (start_at timestamptz primary key);

create table if not exists holds (
  token text primary key,
  service text not null,
  start_at timestamptz not null,
  end_at timestamptz not null,
  ip text not null,
  expires_at timestamptz not null
);

create table if not exists contact_messages (
  id bigserial primary key,
  prenom text not null,
  email text not null,
  tel text not null default '',
  message text not null,
  consent_text text not null,
  consent_at timestamptz not null,
  mail_error text,
  created_at timestamptz not null
);
