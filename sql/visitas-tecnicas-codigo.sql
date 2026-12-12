-- Código atômico da visita (VIS-AAAA-NNN) e auditoria de finalização e envio.
-- O script sql/visitas-tecnicas.sql já foi aplicado. Rode este aqui no SQL Editor do ERP.
-- Não emite NFS-e, não altera Cora e não mexe no banco do Gestão.

ALTER TABLE public.erp_visitas_tecnicas
  ADD COLUMN IF NOT EXISTS finalizado_por text,
  ADD COLUMN IF NOT EXISTS finalizado_em timestamptz,
  ADD COLUMN IF NOT EXISTS enviado_por text,
  ADD COLUMN IF NOT EXISTS enviado_em timestamptz;

CREATE TABLE IF NOT EXISTS public.erp_visitas_codigos (
  ano integer PRIMARY KEY CHECK (ano BETWEEN 2000 AND 9999),
  ultimo integer NOT NULL CHECK (ultimo >= 0)
);

INSERT INTO public.erp_visitas_codigos (ano, ultimo)
SELECT
  substring(codigo_sequencial from 5 for 4)::integer,
  MAX(substring(codigo_sequencial from 10)::integer)
FROM public.erp_visitas_tecnicas
WHERE codigo_sequencial ~ '^VIS-[0-9]{4}-[0-9]+$'
GROUP BY 1
ON CONFLICT (ano) DO UPDATE
SET ultimo = GREATEST(public.erp_visitas_codigos.ultimo, EXCLUDED.ultimo);

CREATE OR REPLACE FUNCTION public.erp_proximo_codigo_visita(p_ano integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  proximo integer;
BEGIN
  IF p_ano IS NULL OR p_ano < 2000 OR p_ano > 9999 THEN
    RAISE EXCEPTION 'Ano da visita inválido.';
  END IF;
  INSERT INTO public.erp_visitas_codigos (ano, ultimo)
  VALUES (p_ano, 1)
  ON CONFLICT (ano) DO UPDATE
  SET ultimo = public.erp_visitas_codigos.ultimo + 1
  RETURNING ultimo INTO proximo;
  RETURN 'VIS-' || p_ano::text || '-' || lpad(proximo::text, 3, '0');
END;
$$;

REVOKE ALL ON TABLE public.erp_visitas_codigos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.erp_visitas_codigos TO service_role;
ALTER TABLE public.erp_visitas_codigos ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON FUNCTION public.erp_proximo_codigo_visita(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.erp_proximo_codigo_visita(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
