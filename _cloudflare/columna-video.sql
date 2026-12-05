-- Agrega el link del video a cada auto
alter table public.vehiculos add column if not exists video_url text;
