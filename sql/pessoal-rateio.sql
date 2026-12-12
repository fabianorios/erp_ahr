-- Custo de pessoal: um registro por pessoa e competência,
-- e o nome e o código do centro gravados na linha do rateio.
-- O centro inativado depois do fechamento continua visível no custo fechado.
-- Não apaga custo, rateio nem centro. Não altera o banco do Gestão.
-- Rode sql/pessoas.sql antes, se a pessoa ainda não tiver o tipo colaborador.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

ALTER TABLE public.erp_centros_custo
  ADD COLUMN IF NOT EXISTS codigo text;

ALTER TABLE public.erp_rateios
  ADD COLUMN IF NOT EXISTS centro_nome text,
  ADD COLUMN IF NOT EXISTS centro_codigo text;

DO $$
DECLARE
  duplicados integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.erp_custos_pessoal'::regclass
      AND contype = 'u'
      AND pg_get_constraintdef(oid) ILIKE '%colaborador_id%'
      AND pg_get_constraintdef(oid) ILIKE '%competencia%'
  ) THEN
    SELECT COUNT(*) INTO duplicados
    FROM (
      SELECT colaborador_id, competencia
      FROM public.erp_custos_pessoal
      GROUP BY colaborador_id, competencia
      HAVING COUNT(*) > 1
    ) repetidos;
    IF duplicados > 0 THEN
      RAISE EXCEPTION 'Há mais de um custo para a mesma pessoa na mesma competência. Este arquivo não apaga custo.';
    END IF;
    ALTER TABLE public.erp_custos_pessoal
      ADD CONSTRAINT erp_custos_pessoal_colaborador_id_competencia_key
      UNIQUE (colaborador_id, competencia);
  END IF;
END $$;

UPDATE public.erp_rateios r
SET centro_nome = c.nome,
    centro_codigo = NULLIF(btrim(COALESCE(c.codigo, '')), '')
FROM public.erp_centros_custo c
WHERE c.id = r.centro_custo_id
  AND r.centro_nome IS NULL;

CREATE OR REPLACE FUNCTION public.erp_custo_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  soma numeric;
  ruim integer;
BEGIN
  NEW.competencia := date_trunc('month', NEW.competencia)::date;
  IF NEW.status = 'fechado' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'fechado') THEN
    SELECT COALESCE(SUM(percentual), 0) INTO soma FROM public.erp_rateios WHERE custo_pessoal_id = NEW.id;
    IF round(soma, 2) <> 100 THEN
      RAISE EXCEPTION 'O rateio só fecha quando a soma dos percentuais é 100.';
    END IF;
    SELECT COUNT(*) INTO ruim
    FROM public.erp_rateios r
    JOIN public.erp_centros_custo c ON c.id = r.centro_custo_id
    WHERE r.custo_pessoal_id = NEW.id
      AND (c.tipo NOT IN ('contrato', 'indireto') OR c.ativo IS NOT TRUE);
    IF ruim > 0 THEN
      RAISE EXCEPTION 'O rateio só aceita centro ativo de contrato ou indireto.';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'fechado' THEN
    IF NEW.salario IS DISTINCT FROM OLD.salario
       OR NEW.encargos IS DISTINCT FROM OLD.encargos
       OR NEW.beneficios IS DISTINCT FROM OLD.beneficios
       OR NEW.status IS DISTINCT FROM 'fechado'
       OR NEW.colaborador_id IS DISTINCT FROM OLD.colaborador_id
       OR NEW.competencia IS DISTINCT FROM OLD.competencia THEN
      RAISE EXCEPTION 'Custo de pessoal fechado não pode ser alterado.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_rateio_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  st text;
  tipo_centro text;
  centro_ativo boolean;
  custo_id uuid;
BEGIN
  custo_id := COALESCE(NEW.custo_pessoal_id, OLD.custo_pessoal_id);
  SELECT status INTO st FROM public.erp_custos_pessoal WHERE id = custo_id;
  IF st = 'fechado' THEN
    RAISE EXCEPTION 'Custo de pessoal fechado não pode ser alterado.';
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT tipo, ativo INTO tipo_centro, centro_ativo
    FROM public.erp_centros_custo WHERE id = NEW.centro_custo_id;
    IF tipo_centro IS NULL THEN
      RAISE EXCEPTION 'Centro de custo não encontrado.';
    END IF;
    IF tipo_centro NOT IN ('contrato', 'indireto') THEN
      RAISE EXCEPTION 'O rateio só aceita centro de contrato ou indireto.';
    END IF;
    IF centro_ativo IS NOT TRUE THEN
      RAISE EXCEPTION 'O rateio só aceita centro ativo.';
    END IF;
    IF NEW.centro_nome IS NULL OR btrim(NEW.centro_nome) = '' THEN
      SELECT c.nome, NULLIF(btrim(COALESCE(c.codigo, '')), '')
        INTO NEW.centro_nome, NEW.centro_codigo
      FROM public.erp_centros_custo c
      WHERE c.id = NEW.centro_custo_id;
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_substituir_rateio(p_custo_id uuid, p_linhas jsonb)
RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  st text;
  linha jsonb;
  centro uuid;
  inseridos integer;
BEGIN
  SELECT status INTO st FROM public.erp_custos_pessoal WHERE id = p_custo_id FOR UPDATE;
  IF st IS NULL THEN
    RAISE EXCEPTION 'Custo de pessoal não encontrado.';
  END IF;
  IF st <> 'rascunho' THEN
    RAISE EXCEPTION 'Custo de pessoal fechado não pode ser alterado.';
  END IF;
  DELETE FROM public.erp_rateios WHERE custo_pessoal_id = p_custo_id;
  FOR linha IN SELECT * FROM jsonb_array_elements(COALESCE(p_linhas, '[]'::jsonb))
  LOOP
    centro := (linha->>'centro_custo_id')::uuid;
    INSERT INTO public.erp_rateios (custo_pessoal_id, centro_custo_id, percentual, centro_nome, centro_codigo)
    SELECT
      p_custo_id,
      c.id,
      round((linha->>'percentual')::numeric, 2),
      c.nome,
      NULLIF(btrim(COALESCE(c.codigo, '')), '')
    FROM public.erp_centros_custo c
    WHERE c.id = centro;
    GET DIAGNOSTICS inseridos = ROW_COUNT;
    IF inseridos = 0 THEN
      RAISE EXCEPTION 'Centro de custo não encontrado.';
    END IF;
  END LOOP;
END;
$$;
