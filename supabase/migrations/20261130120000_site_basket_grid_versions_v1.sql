-- Histórico da grade de cestas: cada gravação do Admin guarda a grade resultante,
-- quem salvou e o que mudou, para consultar e restaurar uma versão anterior.
-- Só o servidor (service_role) lê e grava; o navegador não tem acesso direto.

CREATE TABLE IF NOT EXISTS public.site_basket_grid_versions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  operator text NOT NULL DEFAULT 'Admin',
  source text NOT NULL DEFAULT 'editor',
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  snapshot jsonb NOT NULL
);

COMMENT ON TABLE public.site_basket_grid_versions IS
  'Versões salvas da grade de cestas do Admin (composição por sessão e preços). Mantidas as 200 mais recentes pelo site-admin-v1.';

CREATE INDEX IF NOT EXISTS site_basket_grid_versions_created_at_idx
  ON public.site_basket_grid_versions (created_at DESC);

ALTER TABLE public.site_basket_grid_versions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.site_basket_grid_versions FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.site_basket_grid_versions TO service_role;
