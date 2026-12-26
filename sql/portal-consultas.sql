-- Configuração do portal de consultas por cliente, independente de propostas.
-- Cada versão registra quem alterou e o evento enviado ao portal.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

BEGIN;

DO $$
DECLARE
  restricao record;
BEGIN
  FOR restricao IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.user_roles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%beta_tester%'
  LOOP
    EXECUTE format('ALTER TABLE public.user_roles DROP CONSTRAINT %I', restricao.conname);
  END LOOP;
END $$;

ALTER TABLE public.user_roles
  ADD CONSTRAINT user_roles_role_check
  CHECK (role IN ('admin', 'consultor', 'editor', 'beta_tester', 'financeiro'));

CREATE TABLE IF NOT EXISTS public.erp_cliente_portal (
  cliente_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  versao bigint NOT NULL CHECK (versao >= 1),
  corpo text NOT NULL CHECK (jsonb_typeof(corpo::jsonb) = 'object'),
  alterado_por uuid NOT NULL,
  alterado_por_nome text NOT NULL DEFAULT '',
  criado_em timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pendente'
    CHECK (status IN ('pendente', 'aplicado', 'agendado', 'ignorado', 'substituido')),
  erro text,
  enviado_em timestamptz,
  ultima_tentativa_em timestamptz,
  versao_portal bigint,
  PRIMARY KEY (cliente_id, versao)
);

CREATE INDEX IF NOT EXISTS erp_cliente_portal_pendente_idx
  ON public.erp_cliente_portal (ultima_tentativa_em NULLS FIRST)
  WHERE status = 'pendente';

ALTER TABLE public.erp_cliente_portal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.erp_cliente_portal FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.erp_cliente_portal TO service_role;

CREATE OR REPLACE FUNCTION public.erp_salvar_cliente_portal(
  p_cliente_id uuid,
  p_versao_esperada bigint,
  p_config jsonb,
  p_usuario uuid,
  p_nome text
)
RETURNS SETOF public.erp_cliente_portal
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_cliente boolean;
  v_atual bigint := 0;
  v_portal bigint := 0;
  v_nova bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = p_usuario AND role IN ('admin', 'financeiro')
  ) THEN
    RAISE EXCEPTION 'PORTAL_SEM_PERMISSAO';
  END IF;

  SELECT cliente INTO v_cliente FROM public.clients WHERE id = p_cliente_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'PORTAL_CLIENTE_NAO_ENCONTRADO';
  END IF;

  SELECT versao, coalesce(versao_portal, 0) INTO v_atual, v_portal
  FROM public.erp_cliente_portal
  WHERE cliente_id = p_cliente_id
  ORDER BY versao DESC
  LIMIT 1;
  v_atual := coalesce(v_atual, 0);
  v_portal := coalesce(v_portal, 0);

  IF p_versao_esperada IS DISTINCT FROM v_atual THEN
    RAISE EXCEPTION 'PORTAL_CONFLITO';
  END IF;

  IF NOT v_cliente AND (v_atual = 0 OR (p_config->>'ativo')::boolean IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'PORTAL_NAO_CLIENTE';
  END IF;

  v_nova := greatest(v_atual, v_portal) + 1;

  UPDATE public.erp_cliente_portal
  SET status = 'substituido'
  WHERE cliente_id = p_cliente_id AND status = 'pendente';

  RETURN QUERY
  INSERT INTO public.erp_cliente_portal (cliente_id, versao, corpo, alterado_por, alterado_por_nome)
  VALUES (
    p_cliente_id,
    v_nova,
    (p_config || jsonb_build_object(
      'evento_id', gen_random_uuid()::text,
      'tipo', 'cliente.configuracao_alterada',
      'erp_cliente_id', p_cliente_id::text,
      'versao', v_nova
    ))::text,
    p_usuario,
    coalesce(p_nome, '')
  )
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.erp_salvar_cliente_portal(uuid, bigint, jsonb, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.erp_salvar_cliente_portal(uuid, bigint, jsonb, uuid, text) TO service_role;

-- Impede retirar o tipo cliente enquanto o portal estiver ativo ou aguardando envio.
CREATE OR REPLACE FUNCTION public.erp_cliente_portal_tipo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_atual public.erp_cliente_portal%ROWTYPE;
BEGIN
  IF OLD.cliente AND NOT NEW.cliente THEN
    SELECT * INTO v_atual
    FROM public.erp_cliente_portal
    WHERE cliente_id = OLD.id
    ORDER BY versao DESC
    LIMIT 1;
    IF FOUND AND (
      (v_atual.corpo::jsonb->>'ativo')::boolean
      OR v_atual.status IN ('pendente', 'ignorado')
      OR (v_atual.corpo::jsonb->>'vigente_desde')::timestamptz > now()
    ) THEN
      RAISE EXCEPTION 'Suspenda o portal de consultas deste cliente e aguarde a confirmação do portal antes de retirar o tipo Cliente.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.erp_cliente_portal_tipo() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS erp_cliente_portal_tipo ON public.clients;
CREATE TRIGGER erp_cliente_portal_tipo
BEFORE UPDATE OF cliente ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.erp_cliente_portal_tipo();

COMMIT;

-- Para conceder o perfil financeiro a um usuário existente:
-- INSERT INTO public.user_roles (user_id, role) VALUES ('<id do usuário>', 'financeiro');

NOTIFY pgrst, 'reload schema';
