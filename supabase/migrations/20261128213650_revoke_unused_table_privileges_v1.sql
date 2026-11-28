-- anon e authenticated nunca usam TRUNCATE, TRIGGER nem REFERENCES; os dados saem
-- pelas Edge Functions com a chave de serviço. Remove os privilégios que sobraram.
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate, trigger, references on tables from anon, authenticated;
