-- Instalação completa do portal de consultas no banco Supabase do ERP AHR.
-- Reúne os scripts de instalação do portal na ordem indicada abaixo.
-- 1. Faça uma cópia de segurança do banco.
-- 2. Abra o SQL Editor do projeto Supabase do ERP AHR.
-- 3. Cole e execute este arquivo inteiro, de uma só vez.
--
-- Parte do banco existente do ERP. Serve para um banco sem o portal e para um banco
-- com migrações parciais. As etapas 1 a 6 são ignoradas quando já estão aplicadas,
-- preservando os cadastros e os títulos existentes.
-- Tudo ocorre em uma única transação. Se houver erro, nenhuma alteração deste arquivo permanece.
--
-- 1. sql/pessoas.sql
-- 2. sql/titulos-grupo.sql
-- 3. sql/boleto-cora.sql
-- 4. sql/boleto-cora-vencimento.sql
-- 5. sql/nfse-nacional.sql
-- 6. sql/nfse-parcelas.sql
-- 7. sql/portal-consultas.sql
-- 8. sql/portal-cobranca.sql
-- 9. sql/portal-global.sql

BEGIN;
SET LOCAL lock_timeout = '15s';
DO $verificacao$
DECLARE
  faltando text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_instalacao_completa'));
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_global'));

  SELECT string_agg('public.' || t, ', ' ORDER BY t) INTO faltando
  FROM unnest(ARRAY[
    'clients','user_roles','erp_centros_custo','erp_colaboradores','erp_propostas',
    'erp_contratos','erp_despesas','erp_contas_pagar','erp_contas_receber','erp_nfse','erp_boletos'
  ]) AS t
  WHERE to_regclass('public.' || t) IS NULL;
  IF faltando IS NOT NULL THEN
    RAISE EXCEPTION 'Este banco não contém a estrutura base do ERP AHR. Tabelas ausentes: %', faltando;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
    WHERE attrelid = to_regclass('public.erp_propostas') AND attname = 'agenda_pagamento' AND NOT attisdropped
  ) THEN
    RAISE EXCEPTION 'Falta a coluna public.erp_propostas.agenda_pagamento. Aplique sql/agenda-pagamento.sql antes desta instalação.';
  END IF;
END
$verificacao$;

-- ===== 1/9: sql/pessoas.sql =====

DO $etapa$
BEGIN
  IF (
  (SELECT count(*) FROM pg_attribute
     WHERE attrelid = to_regclass('public.clients') AND NOT attisdropped AND attnum > 0
       AND attname IN ('cliente','fornecedor','colaborador')) = 3 AND
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.clients') AND conname = 'clients_tipo_chk') AND
  (SELECT count(*) FROM pg_attribute
     WHERE attrelid = to_regclass('public.erp_colaboradores') AND NOT attisdropped AND attnum > 0
       AND attname IN ('pessoa_id')) = 1 AND
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.erp_colaboradores') AND conname = 'erp_colaboradores_pessoa_id_fkey') AND
  to_regclass('public.erp_colaboradores_pessoa_uidx') IS NOT NULL
  ) THEN
    RAISE NOTICE 'sql/pessoas.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- Cadastro único de pessoas no ERP.
-- Uma linha em clients pode ser cliente, fornecedor e colaborador ao mesmo tempo.
-- Não apaga cliente, colaborador, despesa nem custo. Não altera o banco do Gestão.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS cliente boolean NOT NULL DEFAULT true;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS fornecedor boolean NOT NULL DEFAULT false;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS colaborador boolean NOT NULL DEFAULT false;

ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_tipo_chk;
ALTER TABLE public.clients
  ADD CONSTRAINT clients_tipo_chk CHECK (cliente OR fornecedor OR colaborador);

ALTER TABLE public.erp_colaboradores ADD COLUMN IF NOT EXISTS pessoa_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'erp_colaboradores_pessoa_id_fkey'
  ) THEN
    ALTER TABLE public.erp_colaboradores
      ADD CONSTRAINT erp_colaboradores_pessoa_id_fkey
      FOREIGN KEY (pessoa_id) REFERENCES public.clients(id);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS erp_colaboradores_pessoa_uidx
  ON public.erp_colaboradores (pessoa_id) WHERE pessoa_id IS NOT NULL;

-- Cada colaborador já gravado vira uma pessoa do tipo colaborador, sem mexer no custo.
DO $$
DECLARE
  col record;
  nova uuid;
BEGIN
  FOR col IN
    SELECT id, nome FROM public.erp_colaboradores WHERE pessoa_id IS NULL ORDER BY created_at
  LOOP
    INSERT INTO public.clients (name, document, cliente, fornecedor, colaborador)
    VALUES (col.nome, NULL, false, false, true)
    RETURNING id INTO nova;
    UPDATE public.erp_colaboradores SET pessoa_id = nova WHERE id = col.id;
  END LOOP;
END $$;
$script$;
  END IF;
END
$etapa$;

-- ===== 2/9: sql/titulos-grupo.sql =====

DO $etapa$
BEGIN
  IF (
  (SELECT count(*) FROM pg_attribute
     WHERE attrelid = to_regclass('public.erp_contas_receber') AND NOT attisdropped AND attnum > 0
       AND attname IN ('proposta_id','parcela','origem','forma_recebimento','numero_nf','tipo_vencimento','prazo_dias','quantidade_parcelas','banco')) = 9 AND
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.erp_contas_receber') AND conname = 'erp_contas_receber_vinculo_chk') AND
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.erp_contas_receber') AND conname = 'erp_contas_receber_recebimento_chk') AND
  to_regclass('public.erp_contas_receber_parcela_uidx') IS NOT NULL AND
  EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = to_regclass('public.erp_propostas') AND tgname = 'erp_propostas_aceita_titulos' AND NOT tgisinternal) AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_titulo_guard' AND md5(replace(p.prosrc, 'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' AND NOT (coalesce(current_setting(''erp.portal_fiscal'', true), '''') = NEW.id::text AND EXISTS (SELECT 1 FROM public.erp_portal_cobrancas pc WHERE pc.titulo_id = NEW.id AND pc.tipo = ''consumo_fiscal'')) THEN', 'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' THEN')) = 'a1217681bfe8a3724d84d340852e88e7') AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_gerar_titulos_proposta' AND md5(p.prosrc) = 'f240d429cd27459cba7493159f4fae78') AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_proposta_aceita_titulos' AND md5(p.prosrc) = '021bf1fcd67eeba1956443b7672583a4') AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_criar_contrato' AND md5(p.prosrc) = 'f34cb592e8a1039d72378ac45937655e') AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_vigorar_contrato' AND md5(p.prosrc) = '421d48839904bf66ea62fb093563236e')
  ) THEN
    RAISE NOTICE 'sql/titulos-grupo.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- Manutenção em grupo das contas a receber.
-- Projeto ERP. Não altera o banco do Gestão.
-- Pode ser executado tenha ou não rodado titulos-previstos.sql, titulos-campos.sql ou titulos-centro.sql.
-- Inclui o centro de custo e permite gravar um campo vazio sem exigir os outros na mesma alteração.
-- Um valor já informado não é apagado. Não emite NFS-e nem boleto. Não duplica parcela.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

ALTER TABLE public.erp_contas_receber
  ALTER COLUMN contrato_id DROP NOT NULL,
  ALTER COLUMN centro_custo_id DROP NOT NULL;

ALTER TABLE public.erp_contas_receber
  ADD COLUMN IF NOT EXISTS proposta_id uuid REFERENCES public.erp_propostas(id),
  ADD COLUMN IF NOT EXISTS parcela integer,
  ADD COLUMN IF NOT EXISTS origem text,
  ADD COLUMN IF NOT EXISTS forma_recebimento text,
  ADD COLUMN IF NOT EXISTS numero_nf text,
  ADD COLUMN IF NOT EXISTS tipo_vencimento text,
  ADD COLUMN IF NOT EXISTS prazo_dias integer,
  ADD COLUMN IF NOT EXISTS quantidade_parcelas integer,
  ADD COLUMN IF NOT EXISTS banco text;

ALTER TABLE public.erp_contas_receber
  ALTER COLUMN tipo_vencimento SET DEFAULT 'data_fixa';

UPDATE public.erp_contas_receber r
SET tipo_vencimento = COALESCE(r.tipo_vencimento, 'data_fixa'),
    quantidade_parcelas = COALESCE(r.quantidade_parcelas, jsonb_array_length(p.agenda_pagamento->'parcelas'))
FROM public.erp_propostas p
WHERE r.proposta_id = p.id
  AND r.parcela IS NOT NULL
  AND jsonb_typeof(p.agenda_pagamento->'parcelas') = 'array';

ALTER TABLE public.erp_contas_receber
  DROP CONSTRAINT IF EXISTS erp_contas_receber_vinculo_chk;

ALTER TABLE public.erp_contas_receber
  ADD CONSTRAINT erp_contas_receber_vinculo_chk CHECK (
    (
      proposta_id IS NOT NULL
      AND parcela IS NOT NULL
      AND parcela > 0
      AND origem IS NULL
      AND cliente_id IS NOT NULL
      AND (quantidade_parcelas IS NULL OR quantidade_parcelas >= parcela)
    )
    OR (
      contrato_id IS NOT NULL
      AND proposta_id IS NULL
      AND origem IS NULL
      AND parcela IS NULL
    )
    OR (
      contrato_id IS NULL
      AND proposta_id IS NULL
      AND parcela IS NOT NULL
      AND parcela > 0
      AND quantidade_parcelas IS NOT NULL
      AND quantidade_parcelas >= parcela
      AND origem IS NOT NULL
      AND char_length(btrim(origem)) BETWEEN 2 AND 200
      AND cliente_id IS NOT NULL
    )
  );

ALTER TABLE public.erp_contas_receber
  DROP CONSTRAINT IF EXISTS erp_contas_receber_recebimento_chk;

ALTER TABLE public.erp_contas_receber
  ADD CONSTRAINT erp_contas_receber_recebimento_chk CHECK (
    (forma_recebimento IS NULL OR forma_recebimento IN ('boleto', 'pix', 'transferencia', 'outro'))
    AND (tipo_vencimento IS NULL OR tipo_vencimento IN ('data_fixa', 'prazo_dias'))
    AND (tipo_vencimento IS DISTINCT FROM 'prazo_dias' OR (prazo_dias IS NOT NULL AND prazo_dias > 0))
    AND (tipo_vencimento IS DISTINCT FROM 'data_fixa' OR prazo_dias IS NULL)
    AND (banco IS NULL OR char_length(btrim(banco)) BETWEEN 2 AND 80)
    AND (numero_nf IS NULL OR char_length(btrim(numero_nf)) BETWEEN 1 AND 40)
  );

CREATE UNIQUE INDEX IF NOT EXISTS erp_contas_receber_parcela_uidx
  ON public.erp_contas_receber (proposta_id, parcela)
  WHERE proposta_id IS NOT NULL AND parcela IS NOT NULL;

CREATE OR REPLACE FUNCTION public.erp_titulo_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  contrato public.erp_contratos%ROWTYPE;
  proposta_status text;
  proposta_cliente uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.valor_recebido := NULL;
    NEW.data_recebimento := NULL;
    NEW.meio_recebimento := NULL;
    NEW.status := 'previsto';
    IF NEW.proposta_id IS NOT NULL THEN
      SELECT status, cliente_id INTO proposta_status, proposta_cliente
      FROM public.erp_propostas WHERE id = NEW.proposta_id;
      IF proposta_status IS NULL THEN
        RAISE EXCEPTION 'Proposta não encontrada.';
      END IF;
      IF proposta_status <> 'aceita' THEN
        RAISE EXCEPTION 'Conta prevista só nasce de proposta aceita.';
      END IF;
      IF NEW.parcela IS NULL OR NEW.parcela <= 0 THEN
        RAISE EXCEPTION 'A parcela da proposta é obrigatória.';
      END IF;
      NEW.origem := NULL;
      IF NEW.cliente_id IS NULL THEN
        NEW.cliente_id := proposta_cliente;
      END IF;
      IF NEW.contrato_id IS NOT NULL THEN
        SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Contrato não encontrado.';
        END IF;
        IF contrato.proposta_id IS DISTINCT FROM NEW.proposta_id THEN
          RAISE EXCEPTION 'O contrato não é desta proposta.';
        END IF;
        IF contrato.status NOT IN ('rascunho', 'vigente') THEN
          RAISE EXCEPTION 'Contrato encerrado ou cancelado não recebe parcela prevista.';
        END IF;
        NEW.cliente_id := contrato.cliente_id;
        IF NEW.centro_custo_id IS NULL AND contrato.status = 'vigente' THEN
          NEW.centro_custo_id := contrato.centro_custo_id;
        END IF;
      END IF;
    ELSIF NEW.contrato_id IS NOT NULL THEN
      SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Contrato não encontrado.';
      END IF;
      IF contrato.status <> 'vigente' THEN
        RAISE EXCEPTION 'Conta a receber só abre com o contrato vigente.';
      END IF;
      NEW.cliente_id := contrato.cliente_id;
      IF NEW.centro_custo_id IS NULL THEN
        NEW.centro_custo_id := contrato.centro_custo_id;
      END IF;
      IF NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'Informe o centro de custo.';
      END IF;
      NEW.proposta_id := NULL;
      NEW.parcela := NULL;
      NEW.origem := NULL;
    ELSE
      NEW.origem := btrim(COALESCE(NEW.origem, ''));
      IF char_length(NEW.origem) < 2 OR char_length(NEW.origem) > 200 THEN
        RAISE EXCEPTION 'Informe de onde veio este título.';
      END IF;
      IF NEW.cliente_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.cliente_id) THEN
        RAISE EXCEPTION 'Informe o cliente.';
      END IF;
      IF NEW.forma_recebimento IS NULL THEN
        RAISE EXCEPTION 'Informe a forma de recebimento.';
      END IF;
      IF NEW.banco IS NULL OR char_length(btrim(NEW.banco)) < 2 THEN
        RAISE EXCEPTION 'Informe o banco de recebimento.';
      END IF;
      IF NEW.parcela IS NULL OR NEW.parcela <= 0 OR NEW.quantidade_parcelas IS NULL OR NEW.quantidade_parcelas < NEW.parcela THEN
        RAISE EXCEPTION 'Informe a quantidade de parcelas.';
      END IF;
      NEW.contrato_id := NULL;
      NEW.proposta_id := NULL;
      IF NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'Informe o centro de custo.';
      END IF;
    END IF;
  ELSE
    IF OLD.proposta_id IS NOT NULL AND NEW.proposta_id IS DISTINCT FROM OLD.proposta_id THEN
      RAISE EXCEPTION 'A proposta do título não muda.';
    END IF;
    IF OLD.proposta_id IS NULL AND NEW.proposta_id IS NOT NULL AND (NEW.parcela IS NULL OR NEW.parcela <= 0) THEN
      RAISE EXCEPTION 'A proposta do título não muda.';
    END IF;
    IF OLD.parcela IS NOT NULL AND NEW.parcela IS DISTINCT FROM OLD.parcela THEN
      RAISE EXCEPTION 'A parcela do título não muda.';
    END IF;
    IF OLD.contrato_id IS NOT NULL AND NEW.contrato_id IS DISTINCT FROM OLD.contrato_id THEN
      RAISE EXCEPTION 'O contrato do título não muda.';
    END IF;
    IF NEW.proposta_id IS NOT NULL AND NEW.contrato_id IS NULL THEN
      IF NEW.cliente_id IS DISTINCT FROM OLD.cliente_id OR NEW.origem IS NOT NULL THEN
        RAISE EXCEPTION 'Parcela prevista não muda de cliente nem ganha origem.';
      END IF;
    ELSIF NEW.contrato_id IS NOT NULL THEN
      SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Contrato não encontrado.';
      END IF;
      IF OLD.contrato_id IS NULL AND (NEW.proposta_id IS NULL OR contrato.proposta_id IS DISTINCT FROM NEW.proposta_id) THEN
        RAISE EXCEPTION 'O título só liga ao contrato da mesma proposta.';
      END IF;
      IF NEW.cliente_id IS DISTINCT FROM contrato.cliente_id THEN
        RAISE EXCEPTION 'O cliente da conta vem do contrato.';
      END IF;
      IF NEW.centro_custo_id IS NULL AND contrato.status = 'vigente' THEN
        NEW.centro_custo_id := contrato.centro_custo_id;
      END IF;
      IF NEW.origem IS NOT NULL THEN
        RAISE EXCEPTION 'Parcela de contrato não tem origem avulsa.';
      END IF;
    ELSE
      IF NEW.proposta_id IS NOT NULL THEN
        RAISE EXCEPTION 'Título sem contrato não leva proposta.';
      END IF;
      IF OLD.centro_custo_id IS NOT NULL AND NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'O centro de custo não sai depois de informado.';
      END IF;
      IF OLD.forma_recebimento IS NOT NULL AND NEW.forma_recebimento IS NULL THEN
        RAISE EXCEPTION 'A forma de recebimento não sai depois de informada.';
      END IF;
      IF OLD.banco IS NOT NULL AND NULLIF(btrim(COALESCE(NEW.banco, '')), '') IS NULL THEN
        RAISE EXCEPTION 'O banco de recebimento não sai depois de informado.';
      END IF;
      IF NEW.cliente_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.cliente_id) THEN
        RAISE EXCEPTION 'Informe o cliente.';
      END IF;
      IF OLD.status <> 'previsto' AND NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
        RAISE EXCEPTION 'O cliente só muda enquanto o título está previsto.';
      END IF;
      IF NEW.origem IS DISTINCT FROM OLD.origem AND OLD.status <> 'previsto' THEN
        RAISE EXCEPTION 'A origem só muda enquanto o título está previsto.';
      END IF;
      NEW.origem := btrim(COALESCE(NEW.origem, ''));
      IF char_length(NEW.origem) < 2 OR char_length(NEW.origem) > 200 THEN
        RAISE EXCEPTION 'Informe de onde veio este título.';
      END IF;
    END IF;
    IF OLD.status <> 'previsto'
       AND (NEW.forma_recebimento IS DISTINCT FROM OLD.forma_recebimento
            OR NEW.tipo_vencimento IS DISTINCT FROM OLD.tipo_vencimento
            OR NEW.prazo_dias IS DISTINCT FROM OLD.prazo_dias
            OR NEW.banco IS DISTINCT FROM OLD.banco
            OR NEW.quantidade_parcelas IS DISTINCT FROM OLD.quantidade_parcelas
            OR NEW.centro_custo_id IS DISTINCT FROM OLD.centro_custo_id) THEN
      RAISE EXCEPTION 'Forma, vencimento, banco e centro só mudam enquanto o título está previsto.';
    END IF;
    IF OLD.status <> 'previsto'
       AND (NEW.valor IS DISTINCT FROM OLD.valor
            OR NEW.competencia IS DISTINCT FROM OLD.competencia
            OR NEW.descricao IS DISTINCT FROM OLD.descricao
            OR (NEW.vencimento IS DISTINCT FROM OLD.vencimento
                AND current_setting('erp.ajuste_vencimento', true) IS DISTINCT FROM 'on')) THEN
      RAISE EXCEPTION 'Valor, vencimento e competência só mudam enquanto o título está previsto.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
      (OLD.status = 'previsto' AND NEW.status IN ('faturado', 'cancelado'))
      OR (OLD.status = 'faturado' AND NEW.status IN ('recebido', 'cancelado'))
    ) THEN
      RAISE EXCEPTION 'Transição de status da conta a receber não permitida.';
    END IF;
    IF OLD.status = 'faturado' AND NEW.status = 'cancelado' THEN
      IF EXISTS (SELECT 1 FROM public.erp_nfse n WHERE n.conta_receber_id = NEW.id AND n.status = 'informada') THEN
        RAISE EXCEPTION 'Cancele a NFS-e antes de cancelar a conta.';
      END IF;
      IF EXISTS (SELECT 1 FROM public.erp_boletos b WHERE b.conta_receber_id = NEW.id AND b.status <> 'cancelado') THEN
        RAISE EXCEPTION 'Cancele o boleto antes de cancelar a conta.';
      END IF;
    END IF;
    IF NEW.status = 'recebido' AND OLD.status IS DISTINCT FROM 'recebido' THEN
      IF NEW.valor_recebido IS NULL OR NEW.valor_recebido <= 0 OR NEW.data_recebimento IS NULL
         OR NEW.meio_recebimento NOT IN ('boleto', 'pix', 'manual') THEN
        RAISE EXCEPTION 'A baixa precisa de valor recebido, data e meio.';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.erp_boletos b
        WHERE b.conta_receber_id = NEW.id AND b.status IN ('aberto', 'atrasado')
      ) AND current_setting('erp.baixa_boleto', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'Baixe pelo boleto pago ou cancele o boleto antes da baixa manual.';
      END IF;
    END IF;
    IF NEW.status = 'recebido' AND OLD.status = 'recebido'
       AND (NEW.valor_recebido IS DISTINCT FROM OLD.valor_recebido
            OR NEW.data_recebimento IS DISTINCT FROM OLD.data_recebimento
            OR NEW.meio_recebimento IS DISTINCT FROM OLD.meio_recebimento) THEN
      RAISE EXCEPTION 'A baixa trava valor recebido, data e meio.';
    END IF;
    IF NEW.status <> 'recebido'
       AND (NEW.valor_recebido IS NOT NULL OR NEW.data_recebimento IS NOT NULL OR NEW.meio_recebimento IS NOT NULL) THEN
      RAISE EXCEPTION 'Valor recebido, data e meio só existem na baixa.';
    END IF;
  END IF;
  NEW.numero_nf := NULLIF(btrim(COALESCE(NEW.numero_nf, '')), '');
  IF NEW.forma_recebimento IS NOT NULL AND NEW.forma_recebimento NOT IN ('boleto', 'pix', 'transferencia', 'outro') THEN
    RAISE EXCEPTION 'Forma de recebimento inválida.';
  END IF;
  IF NEW.tipo_vencimento IS NULL THEN
    NEW.tipo_vencimento := 'data_fixa';
  END IF;
  IF NEW.tipo_vencimento NOT IN ('data_fixa', 'prazo_dias') THEN
    RAISE EXCEPTION 'Tipo de vencimento inválido.';
  END IF;
  IF NEW.tipo_vencimento = 'data_fixa' THEN
    NEW.prazo_dias := NULL;
  ELSIF NEW.prazo_dias IS NULL OR NEW.prazo_dias <= 0 THEN
    RAISE EXCEPTION 'Informe o prazo em dias.';
  END IF;
  IF NEW.banco IS NOT NULL THEN
    NEW.banco := btrim(NEW.banco);
    IF char_length(NEW.banco) < 2 OR char_length(NEW.banco) > 80 THEN
      RAISE EXCEPTION 'Informe o banco de recebimento.';
    END IF;
  END IF;
  IF NEW.numero_nf IS NOT NULL AND char_length(NEW.numero_nf) > 40 THEN
    RAISE EXCEPTION 'O número da NF passou de 40 caracteres.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.centro_custo_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.erp_centros_custo c
      WHERE c.id = NEW.centro_custo_id AND c.ativo IS TRUE
    ) THEN
      RAISE EXCEPTION 'Informe o centro de custo.';
    END IF;
  ELSIF NEW.centro_custo_id IS DISTINCT FROM OLD.centro_custo_id
        AND NEW.centro_custo_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.erp_centros_custo c
          WHERE c.id = NEW.centro_custo_id AND c.ativo IS TRUE
        ) THEN
    RAISE EXCEPTION 'Informe o centro de custo.';
  END IF;
  IF NEW.valor <= 0 THEN
    RAISE EXCEPTION 'O valor do título precisa ser maior que zero.';
  END IF;
  IF btrim(NEW.descricao) = '' THEN
    RAISE EXCEPTION 'Informe a descrição do título.';
  END IF;
  NEW.competencia := date_trunc('month', NEW.competencia)::date;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_gerar_titulos_proposta(p_proposta_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  proposta public.erp_propostas%ROWTYPE;
  contrato public.erp_contratos%ROWTYPE;
  tem_contrato boolean := false;
  item jsonb;
  ordem integer;
  total integer;
  venc date;
  val numeric(14,2);
  criados integer := 0;
  ligado uuid;
BEGIN
  SELECT * INTO proposta FROM public.erp_propostas WHERE id = p_proposta_id;
  IF NOT FOUND OR proposta.status <> 'aceita' THEN
    RETURN 0;
  END IF;
  SELECT * INTO contrato FROM public.erp_contratos WHERE proposta_id = p_proposta_id;
  tem_contrato := FOUND AND contrato.status IN ('rascunho', 'vigente');
  IF proposta.agenda_pagamento IS NULL OR jsonb_typeof(proposta.agenda_pagamento->'parcelas') <> 'array' THEN
    RETURN 0;
  END IF;
  total := jsonb_array_length(proposta.agenda_pagamento->'parcelas');
  FOR item, ordem IN
    SELECT parcela, ordinalidade::integer
    FROM jsonb_array_elements(proposta.agenda_pagamento->'parcelas') WITH ORDINALITY AS lista(parcela, ordinalidade)
  LOOP
    IF COALESCE(item->>'vencimento', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      CONTINUE;
    END IF;
    IF COALESCE(item->>'valor', '') !~ '^[0-9]+(\.[0-9]+)?$' THEN
      CONTINUE;
    END IF;
    BEGIN
      venc := (item->>'vencimento')::date;
      val := round((item->>'valor')::numeric, 2);
    EXCEPTION WHEN others THEN
      venc := NULL;
      val := NULL;
    END;
    IF venc IS NULL OR val IS NULL OR val <= 0 THEN
      CONTINUE;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.erp_contas_receber r
      WHERE r.proposta_id = p_proposta_id AND r.parcela = ordem
    ) THEN
      CONTINUE;
    END IF;
    ligado := NULL;
    IF tem_contrato THEN
      SELECT r.id INTO ligado
      FROM public.erp_contas_receber r
      WHERE r.contrato_id = contrato.id
        AND r.proposta_id IS NULL
        AND r.parcela IS NULL
        AND r.origem IS NULL
        AND r.vencimento = venc
        AND r.valor = val
        AND r.status <> 'cancelado'
      LIMIT 1;
    END IF;
    IF ligado IS NOT NULL THEN
      UPDATE public.erp_contas_receber
      SET proposta_id = p_proposta_id, parcela = ordem
      WHERE id = ligado;
      CONTINUE;
    END IF;
    INSERT INTO public.erp_contas_receber (
      contrato_id, proposta_id, cliente_id, centro_custo_id, parcela, quantidade_parcelas,
      tipo_vencimento, descricao, valor, vencimento, competencia, status
    ) VALUES (
      CASE WHEN tem_contrato THEN contrato.id ELSE NULL END,
      p_proposta_id,
      CASE WHEN tem_contrato THEN contrato.cliente_id ELSE proposta.cliente_id END,
      CASE WHEN tem_contrato AND contrato.status = 'vigente' THEN contrato.centro_custo_id ELSE NULL END,
      ordem,
      total,
      'data_fixa',
      'Parcela ' || ordem || '/' || total,
      val,
      venc,
      date_trunc('month', venc)::date,
      'previsto'
    );
    criados := criados + 1;
  END LOOP;
  RETURN criados;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_proposta_aceita_titulos()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.status = 'aceita' AND OLD.status IS DISTINCT FROM 'aceita' THEN
    PERFORM public.erp_gerar_titulos_proposta(NEW.id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS erp_propostas_aceita_titulos ON public.erp_propostas;
CREATE TRIGGER erp_propostas_aceita_titulos
AFTER UPDATE OF status ON public.erp_propostas
FOR EACH ROW EXECUTE FUNCTION public.erp_proposta_aceita_titulos();

CREATE OR REPLACE FUNCTION public.erp_criar_contrato(p_proposta_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  novo uuid;
BEGIN
  INSERT INTO public.erp_contratos (proposta_id, cliente_id, valor_contratado, forma_cobranca, status, texto)
  SELECT p.id, p.cliente_id, p.valor_total, p.forma_cobranca, 'rascunho', ''
  FROM public.erp_propostas p
  WHERE p.id = p_proposta_id AND p.status = 'aceita'
  RETURNING id INTO novo;
  IF novo IS NULL THEN
    RAISE EXCEPTION 'Contrato nasce de uma proposta aceita.';
  END IF;
  UPDATE public.erp_contas_receber
  SET contrato_id = novo,
      cliente_id = (SELECT cliente_id FROM public.erp_contratos WHERE id = novo)
  WHERE proposta_id = p_proposta_id
    AND contrato_id IS NULL
    AND status <> 'cancelado';
  RETURN novo;
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'Uma versão aceita gera no máximo um contrato.';
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_vigorar_contrato(p_id uuid, p_inicio date, p_fim date, p_texto text)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  centro uuid;
  nome text;
  atual text;
  proposta uuid;
BEGIN
  SELECT status, proposta_id INTO atual, proposta FROM public.erp_contratos WHERE id = p_id FOR UPDATE;
  IF atual IS NULL THEN
    RAISE EXCEPTION 'Contrato não encontrado.';
  END IF;
  IF atual <> 'rascunho' THEN
    RAISE EXCEPTION 'Só contrato em rascunho fica vigente.';
  END IF;
  IF p_inicio IS NULL THEN
    RAISE EXCEPTION 'Informe o início da vigência.';
  END IF;
  IF p_fim IS NOT NULL AND p_fim < p_inicio THEN
    RAISE EXCEPTION 'O fim da vigência não pode ser antes do início.';
  END IF;
  UPDATE public.erp_contratos
  SET inicio = p_inicio, fim = p_fim, texto = COALESCE(p_texto, '')
  WHERE id = p_id;
  SELECT id INTO centro FROM public.erp_centros_custo WHERE contrato_id = p_id AND tipo = 'contrato';
  IF centro IS NULL THEN
    SELECT 'Contrato ' || pr.numero || ' v' || pr.versao || ' — ' || c.name INTO nome
    FROM public.erp_contratos ct
    JOIN public.erp_propostas pr ON pr.id = ct.proposta_id
    JOIN public.clients c ON c.id = ct.cliente_id
    WHERE ct.id = p_id;
    INSERT INTO public.erp_centros_custo (nome, tipo, contrato_id, ativo)
    VALUES (COALESCE(nome, 'Contrato'), 'contrato', p_id, true)
    RETURNING id INTO centro;
  END IF;
  UPDATE public.erp_contratos
  SET status = 'vigente', centro_custo_id = centro
  WHERE id = p_id;
  UPDATE public.erp_contas_receber
  SET contrato_id = p_id,
      cliente_id = (SELECT cliente_id FROM public.erp_contratos WHERE id = p_id),
      centro_custo_id = CASE
        WHEN status = 'previsto' THEN COALESCE(centro_custo_id, centro)
        ELSE centro_custo_id
      END
  WHERE proposta_id = proposta
    AND status <> 'cancelado';
  PERFORM public.erp_gerar_titulos_proposta(proposta);
  IF NOT EXISTS (
    SELECT 1 FROM public.erp_contas_receber r
    WHERE r.proposta_id = proposta AND r.status <> 'cancelado'
  ) THEN
    RAISE EXCEPTION 'A proposta precisa da forma de pagamento com as parcelas.';
  END IF;
  RETURN centro;
END;
$$;

GRANT EXECUTE ON FUNCTION public.erp_gerar_titulos_proposta(uuid) TO service_role;

DO $$
DECLARE
  proposta uuid;
BEGIN
  FOR proposta IN SELECT id FROM public.erp_propostas WHERE status = 'aceita'
  LOOP
    PERFORM public.erp_gerar_titulos_proposta(proposta);
  END LOOP;
END $$;

-- Atualização do cache da API feita ao final deste arquivo.
$script$;
  END IF;
END
$etapa$;

-- ===== 3/9: sql/boleto-cora.sql =====

DO $etapa$
BEGIN
  IF (
  (SELECT count(*) FROM pg_attribute
     WHERE attrelid = to_regclass('public.erp_boletos') AND NOT attisdropped AND attnum > 0
       AND attname IN ('linha_digitavel','url_pdf','cora_invoice_id','pix_emv','codigo_barras','pdf_path','cora_status')) = 7 AND
  to_regclass('public.erp_boletos_cora_invoice_uidx') IS NOT NULL
  ) THEN
    RAISE NOTICE 'sql/boleto-cora.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- Boleto Cora no título (erp_boletos, um por conta a receber).
-- Projeto ERP. Não altera o banco do Gestão.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.
-- O PDF não entra no banco nem no git: pdf_path é só o nome do arquivo
-- gravado no servidor, fora da pasta pública, e a API autenticada é quem o lê.

ALTER TABLE public.erp_boletos
  ADD COLUMN IF NOT EXISTS linha_digitavel text,
  ADD COLUMN IF NOT EXISTS url_pdf text,
  ADD COLUMN IF NOT EXISTS cora_invoice_id text,
  ADD COLUMN IF NOT EXISTS pix_emv text,
  ADD COLUMN IF NOT EXISTS codigo_barras text,
  ADD COLUMN IF NOT EXISTS pdf_path text,
  ADD COLUMN IF NOT EXISTS cora_status text;

CREATE UNIQUE INDEX IF NOT EXISTS erp_boletos_cora_invoice_uidx
  ON public.erp_boletos (cora_invoice_id)
  WHERE cora_invoice_id IS NOT NULL;

-- Atualização do cache da API feita ao final deste arquivo.
$script$;
  END IF;
END
$etapa$;

-- ===== 4/9: sql/boleto-cora-vencimento.sql =====

DO $etapa$
BEGIN
  IF (
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_titulo_guard' AND md5(replace(p.prosrc, 'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' AND NOT (coalesce(current_setting(''erp.portal_fiscal'', true), '''') = NEW.id::text AND EXISTS (SELECT 1 FROM public.erp_portal_cobrancas pc WHERE pc.titulo_id = NEW.id AND pc.tipo = ''consumo_fiscal'')) THEN', 'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' THEN')) = 'a1217681bfe8a3724d84d340852e88e7') AND
  EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'erp_ajustar_vencimento_boleto' AND md5(p.prosrc) = '1785ed3966037008726a844557ea9f2c')
  ) THEN
    RAISE NOTICE 'sql/boleto-cora-vencimento.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- Vencimento do boleto Cora já emitido.
-- Projeto ERP. Não altera o banco do Gestão.
-- Rode depois de sql/titulos-grupo.sql. O guard passa a aceitar a nova data
-- só quando a rotina erp_ajustar_vencimento_boleto liga erp.ajuste_vencimento.
-- Não emite, não cancela e não altera boleto nenhum.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

CREATE OR REPLACE FUNCTION public.erp_titulo_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  contrato public.erp_contratos%ROWTYPE;
  proposta_status text;
  proposta_cliente uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.valor_recebido := NULL;
    NEW.data_recebimento := NULL;
    NEW.meio_recebimento := NULL;
    NEW.status := 'previsto';
    IF NEW.proposta_id IS NOT NULL THEN
      SELECT status, cliente_id INTO proposta_status, proposta_cliente
      FROM public.erp_propostas WHERE id = NEW.proposta_id;
      IF proposta_status IS NULL THEN
        RAISE EXCEPTION 'Proposta não encontrada.';
      END IF;
      IF proposta_status <> 'aceita' THEN
        RAISE EXCEPTION 'Conta prevista só nasce de proposta aceita.';
      END IF;
      IF NEW.parcela IS NULL OR NEW.parcela <= 0 THEN
        RAISE EXCEPTION 'A parcela da proposta é obrigatória.';
      END IF;
      NEW.origem := NULL;
      IF NEW.cliente_id IS NULL THEN
        NEW.cliente_id := proposta_cliente;
      END IF;
      IF NEW.contrato_id IS NOT NULL THEN
        SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'Contrato não encontrado.';
        END IF;
        IF contrato.proposta_id IS DISTINCT FROM NEW.proposta_id THEN
          RAISE EXCEPTION 'O contrato não é desta proposta.';
        END IF;
        IF contrato.status NOT IN ('rascunho', 'vigente') THEN
          RAISE EXCEPTION 'Contrato encerrado ou cancelado não recebe parcela prevista.';
        END IF;
        NEW.cliente_id := contrato.cliente_id;
        IF NEW.centro_custo_id IS NULL AND contrato.status = 'vigente' THEN
          NEW.centro_custo_id := contrato.centro_custo_id;
        END IF;
      END IF;
    ELSIF NEW.contrato_id IS NOT NULL THEN
      SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Contrato não encontrado.';
      END IF;
      IF contrato.status <> 'vigente' THEN
        RAISE EXCEPTION 'Conta a receber só abre com o contrato vigente.';
      END IF;
      NEW.cliente_id := contrato.cliente_id;
      IF NEW.centro_custo_id IS NULL THEN
        NEW.centro_custo_id := contrato.centro_custo_id;
      END IF;
      IF NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'Informe o centro de custo.';
      END IF;
      NEW.proposta_id := NULL;
      NEW.parcela := NULL;
      NEW.origem := NULL;
    ELSE
      NEW.origem := btrim(COALESCE(NEW.origem, ''));
      IF char_length(NEW.origem) < 2 OR char_length(NEW.origem) > 200 THEN
        RAISE EXCEPTION 'Informe de onde veio este título.';
      END IF;
      IF NEW.cliente_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.cliente_id) THEN
        RAISE EXCEPTION 'Informe o cliente.';
      END IF;
      IF NEW.forma_recebimento IS NULL THEN
        RAISE EXCEPTION 'Informe a forma de recebimento.';
      END IF;
      IF NEW.banco IS NULL OR char_length(btrim(NEW.banco)) < 2 THEN
        RAISE EXCEPTION 'Informe o banco de recebimento.';
      END IF;
      IF NEW.parcela IS NULL OR NEW.parcela <= 0 OR NEW.quantidade_parcelas IS NULL OR NEW.quantidade_parcelas < NEW.parcela THEN
        RAISE EXCEPTION 'Informe a quantidade de parcelas.';
      END IF;
      NEW.contrato_id := NULL;
      NEW.proposta_id := NULL;
      IF NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'Informe o centro de custo.';
      END IF;
    END IF;
  ELSE
    IF OLD.proposta_id IS NOT NULL AND NEW.proposta_id IS DISTINCT FROM OLD.proposta_id THEN
      RAISE EXCEPTION 'A proposta do título não muda.';
    END IF;
    IF OLD.proposta_id IS NULL AND NEW.proposta_id IS NOT NULL AND (NEW.parcela IS NULL OR NEW.parcela <= 0) THEN
      RAISE EXCEPTION 'A proposta do título não muda.';
    END IF;
    IF OLD.parcela IS NOT NULL AND NEW.parcela IS DISTINCT FROM OLD.parcela THEN
      RAISE EXCEPTION 'A parcela do título não muda.';
    END IF;
    IF OLD.contrato_id IS NOT NULL AND NEW.contrato_id IS DISTINCT FROM OLD.contrato_id THEN
      RAISE EXCEPTION 'O contrato do título não muda.';
    END IF;
    IF NEW.proposta_id IS NOT NULL AND NEW.contrato_id IS NULL THEN
      IF NEW.cliente_id IS DISTINCT FROM OLD.cliente_id OR NEW.origem IS NOT NULL THEN
        RAISE EXCEPTION 'Parcela prevista não muda de cliente nem ganha origem.';
      END IF;
    ELSIF NEW.contrato_id IS NOT NULL THEN
      SELECT * INTO contrato FROM public.erp_contratos WHERE id = NEW.contrato_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Contrato não encontrado.';
      END IF;
      IF OLD.contrato_id IS NULL AND (NEW.proposta_id IS NULL OR contrato.proposta_id IS DISTINCT FROM NEW.proposta_id) THEN
        RAISE EXCEPTION 'O título só liga ao contrato da mesma proposta.';
      END IF;
      IF NEW.cliente_id IS DISTINCT FROM contrato.cliente_id THEN
        RAISE EXCEPTION 'O cliente da conta vem do contrato.';
      END IF;
      IF NEW.centro_custo_id IS NULL AND contrato.status = 'vigente' THEN
        NEW.centro_custo_id := contrato.centro_custo_id;
      END IF;
      IF NEW.origem IS NOT NULL THEN
        RAISE EXCEPTION 'Parcela de contrato não tem origem avulsa.';
      END IF;
    ELSE
      IF NEW.proposta_id IS NOT NULL THEN
        RAISE EXCEPTION 'Título sem contrato não leva proposta.';
      END IF;
      IF OLD.centro_custo_id IS NOT NULL AND NEW.centro_custo_id IS NULL THEN
        RAISE EXCEPTION 'O centro de custo não sai depois de informado.';
      END IF;
      IF OLD.forma_recebimento IS NOT NULL AND NEW.forma_recebimento IS NULL THEN
        RAISE EXCEPTION 'A forma de recebimento não sai depois de informada.';
      END IF;
      IF OLD.banco IS NOT NULL AND NULLIF(btrim(COALESCE(NEW.banco, '')), '') IS NULL THEN
        RAISE EXCEPTION 'O banco de recebimento não sai depois de informado.';
      END IF;
      IF NEW.cliente_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = NEW.cliente_id) THEN
        RAISE EXCEPTION 'Informe o cliente.';
      END IF;
      IF OLD.status <> 'previsto' AND NEW.cliente_id IS DISTINCT FROM OLD.cliente_id THEN
        RAISE EXCEPTION 'O cliente só muda enquanto o título está previsto.';
      END IF;
      IF NEW.origem IS DISTINCT FROM OLD.origem AND OLD.status <> 'previsto' THEN
        RAISE EXCEPTION 'A origem só muda enquanto o título está previsto.';
      END IF;
      NEW.origem := btrim(COALESCE(NEW.origem, ''));
      IF char_length(NEW.origem) < 2 OR char_length(NEW.origem) > 200 THEN
        RAISE EXCEPTION 'Informe de onde veio este título.';
      END IF;
    END IF;
    IF OLD.status <> 'previsto'
       AND (NEW.forma_recebimento IS DISTINCT FROM OLD.forma_recebimento
            OR NEW.tipo_vencimento IS DISTINCT FROM OLD.tipo_vencimento
            OR NEW.prazo_dias IS DISTINCT FROM OLD.prazo_dias
            OR NEW.banco IS DISTINCT FROM OLD.banco
            OR NEW.quantidade_parcelas IS DISTINCT FROM OLD.quantidade_parcelas
            OR NEW.centro_custo_id IS DISTINCT FROM OLD.centro_custo_id) THEN
      RAISE EXCEPTION 'Forma, vencimento, banco e centro só mudam enquanto o título está previsto.';
    END IF;
    IF OLD.status <> 'previsto'
       AND (NEW.valor IS DISTINCT FROM OLD.valor
            OR NEW.competencia IS DISTINCT FROM OLD.competencia
            OR NEW.descricao IS DISTINCT FROM OLD.descricao
            OR (NEW.vencimento IS DISTINCT FROM OLD.vencimento
                AND current_setting('erp.ajuste_vencimento', true) IS DISTINCT FROM 'on')) THEN
      RAISE EXCEPTION 'Valor, vencimento e competência só mudam enquanto o título está previsto.';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
      (OLD.status = 'previsto' AND NEW.status IN ('faturado', 'cancelado'))
      OR (OLD.status = 'faturado' AND NEW.status IN ('recebido', 'cancelado'))
    ) THEN
      RAISE EXCEPTION 'Transição de status da conta a receber não permitida.';
    END IF;
    IF OLD.status = 'faturado' AND NEW.status = 'cancelado' THEN
      IF EXISTS (SELECT 1 FROM public.erp_nfse n WHERE n.conta_receber_id = NEW.id AND n.status = 'informada') THEN
        RAISE EXCEPTION 'Cancele a NFS-e antes de cancelar a conta.';
      END IF;
      IF EXISTS (SELECT 1 FROM public.erp_boletos b WHERE b.conta_receber_id = NEW.id AND b.status <> 'cancelado') THEN
        RAISE EXCEPTION 'Cancele o boleto antes de cancelar a conta.';
      END IF;
    END IF;
    IF NEW.status = 'recebido' AND OLD.status IS DISTINCT FROM 'recebido' THEN
      IF NEW.valor_recebido IS NULL OR NEW.valor_recebido <= 0 OR NEW.data_recebimento IS NULL
         OR NEW.meio_recebimento NOT IN ('boleto', 'pix', 'manual') THEN
        RAISE EXCEPTION 'A baixa precisa de valor recebido, data e meio.';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.erp_boletos b
        WHERE b.conta_receber_id = NEW.id AND b.status IN ('aberto', 'atrasado')
      ) AND current_setting('erp.baixa_boleto', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'Baixe pelo boleto pago ou cancele o boleto antes da baixa manual.';
      END IF;
    END IF;
    IF NEW.status = 'recebido' AND OLD.status = 'recebido'
       AND (NEW.valor_recebido IS DISTINCT FROM OLD.valor_recebido
            OR NEW.data_recebimento IS DISTINCT FROM OLD.data_recebimento
            OR NEW.meio_recebimento IS DISTINCT FROM OLD.meio_recebimento) THEN
      RAISE EXCEPTION 'A baixa trava valor recebido, data e meio.';
    END IF;
    IF NEW.status <> 'recebido'
       AND (NEW.valor_recebido IS NOT NULL OR NEW.data_recebimento IS NOT NULL OR NEW.meio_recebimento IS NOT NULL) THEN
      RAISE EXCEPTION 'Valor recebido, data e meio só existem na baixa.';
    END IF;
  END IF;
  NEW.numero_nf := NULLIF(btrim(COALESCE(NEW.numero_nf, '')), '');
  IF NEW.forma_recebimento IS NOT NULL AND NEW.forma_recebimento NOT IN ('boleto', 'pix', 'transferencia', 'outro') THEN
    RAISE EXCEPTION 'Forma de recebimento inválida.';
  END IF;
  IF NEW.tipo_vencimento IS NULL THEN
    NEW.tipo_vencimento := 'data_fixa';
  END IF;
  IF NEW.tipo_vencimento NOT IN ('data_fixa', 'prazo_dias') THEN
    RAISE EXCEPTION 'Tipo de vencimento inválido.';
  END IF;
  IF NEW.tipo_vencimento = 'data_fixa' THEN
    NEW.prazo_dias := NULL;
  ELSIF NEW.prazo_dias IS NULL OR NEW.prazo_dias <= 0 THEN
    RAISE EXCEPTION 'Informe o prazo em dias.';
  END IF;
  IF NEW.banco IS NOT NULL THEN
    NEW.banco := btrim(NEW.banco);
    IF char_length(NEW.banco) < 2 OR char_length(NEW.banco) > 80 THEN
      RAISE EXCEPTION 'Informe o banco de recebimento.';
    END IF;
  END IF;
  IF NEW.numero_nf IS NOT NULL AND char_length(NEW.numero_nf) > 40 THEN
    RAISE EXCEPTION 'O número da NF passou de 40 caracteres.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.centro_custo_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.erp_centros_custo c
      WHERE c.id = NEW.centro_custo_id AND c.ativo IS TRUE
    ) THEN
      RAISE EXCEPTION 'Informe o centro de custo.';
    END IF;
  ELSIF NEW.centro_custo_id IS DISTINCT FROM OLD.centro_custo_id
        AND NEW.centro_custo_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.erp_centros_custo c
          WHERE c.id = NEW.centro_custo_id AND c.ativo IS TRUE
        ) THEN
    RAISE EXCEPTION 'Informe o centro de custo.';
  END IF;
  IF NEW.valor <= 0 THEN
    RAISE EXCEPTION 'O valor do título precisa ser maior que zero.';
  END IF;
  IF btrim(NEW.descricao) = '' THEN
    RAISE EXCEPTION 'Informe a descrição do título.';
  END IF;
  NEW.competencia := date_trunc('month', NEW.competencia)::date;
  RETURN NEW;
END;
$$;


CREATE OR REPLACE FUNCTION public.erp_ajustar_vencimento_boleto(
  p_boleto_id uuid,
  p_data date
) RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  bol public.erp_boletos%ROWTYPE;
BEGIN
  IF p_data IS NULL THEN
    RAISE EXCEPTION 'Vencimento inválido.';
  END IF;
  SELECT * INTO bol FROM public.erp_boletos WHERE id = p_boleto_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Boleto não encontrado.';
  END IF;
  IF bol.status = 'pago' THEN
    RAISE EXCEPTION 'Este boleto já foi pago.';
  END IF;
  IF bol.status = 'cancelado' THEN
    RAISE EXCEPTION 'Este boleto já está cancelado.';
  END IF;
  IF bol.status NOT IN ('aberto', 'atrasado') THEN
    RAISE EXCEPTION 'Este boleto não muda de vencimento.';
  END IF;
  PERFORM set_config('erp.ajuste_vencimento', 'on', true);
  UPDATE public.erp_contas_receber
  SET vencimento = p_data
  WHERE id = bol.conta_receber_id AND status IN ('previsto', 'faturado');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'O vencimento deste título não pode mudar.';
  END IF;
  UPDATE public.erp_boletos
  SET vencimento = p_data,
      status = CASE WHEN status = 'atrasado' AND p_data >= CURRENT_DATE THEN 'aberto' ELSE status END,
      cora_status = CASE WHEN status = 'atrasado' AND p_data >= CURRENT_DATE THEN 'OPEN' ELSE cora_status END
  WHERE id = p_boleto_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.erp_ajustar_vencimento_boleto(uuid, date) TO service_role;

-- Atualização do cache da API feita ao final deste arquivo.
$script$;
  END IF;
END
$etapa$;

-- ===== 5/9: sql/nfse-nacional.sql =====

DO $etapa$
BEGIN
  IF (
  (SELECT count(*) FROM pg_attribute
     WHERE attrelid = to_regclass('public.erp_nfse') AND NOT attisdropped AND attnum > 0
       AND attname IN ('pdf_path')) = 1 AND
  EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.erp_nfse')
     AND conname = 'erp_nfse_emissor_check' AND pg_get_constraintdef(oid) LIKE '%nacional%')
  ) THEN
    RAISE NOTICE 'sql/nfse-nacional.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- Emissor Nacional. O título continua nascendo previsto e só então é faturado.
-- O emissor nacional entra ao lado do registro manual e do Giss.

ALTER TABLE public.erp_nfse DROP CONSTRAINT IF EXISTS erp_nfse_emissor_check;
ALTER TABLE public.erp_nfse
  ADD CONSTRAINT erp_nfse_emissor_check CHECK (emissor IN ('manual', 'giss', 'nacional'));

ALTER TABLE public.erp_nfse ADD COLUMN IF NOT EXISTS pdf_path text;
$script$;
  END IF;
END
$etapa$;

-- ===== 6/9: sql/nfse-parcelas.sql =====

DO $etapa$
BEGIN
  IF (
  to_regclass('public.erp_nfse_conta_receber_id_idx') IS NOT NULL AND
  NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.erp_nfse')
     AND contype = 'u' AND pg_get_constraintdef(oid) ILIKE '%conta_receber_id%')
  ) THEN
    RAISE NOTICE 'sql/nfse-parcelas.sql: já aplicado; etapa ignorada.';
  ELSE
    EXECUTE $script$
-- A mesma NFS-e pode ficar ligada a vários títulos, um por parcela.
-- Cada título continua com a própria linha (número, chave e PDF iguais).
-- Este script só tira o UNIQUE de conta_receber_id. Não apaga linha e não mexe em boleto.

DO $$
DECLARE
  nome text;
BEGIN
  FOR nome IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
    WHERE nsp.nspname = 'public'
      AND rel.relname = 'erp_nfse'
      AND con.contype = 'u'
      AND pg_get_constraintdef(con.oid) ILIKE '%conta_receber_id%'
  LOOP
    EXECUTE format('ALTER TABLE public.erp_nfse DROP CONSTRAINT %I', nome);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS erp_nfse_conta_receber_id_idx
  ON public.erp_nfse (conta_receber_id);
$script$;
  END IF;
END
$etapa$;

-- ===== 7/9: sql/portal-consultas.sql =====

-- Configuração do portal de consultas por cliente, independente de propostas.
-- Cada versão registra quem alterou e o evento enviado ao portal.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.

-- Transação individual substituída pela transação única deste arquivo.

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

-- Transação individual substituída pela transação única deste arquivo.

-- Para conceder o perfil financeiro a um usuário existente:
-- INSERT INTO public.user_roles (user_id, role) VALUES ('<id do usuário>', 'financeiro');

-- Atualização do cache da API feita ao final deste arquivo.

-- ===== 8/9: sql/portal-cobranca.sql =====

-- Cobrança do portal de consultas. Execute depois de sql/portal-consultas.sql.
-- Cria títulos avulsos, sem depender de proposta ou contrato.

-- Transação individual substituída pela transação única deste arquivo.

CREATE TABLE IF NOT EXISTS public.erp_portal_cobrancas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  referencia text NOT NULL,
  tipo text NOT NULL CHECK (tipo IN ('recarga', 'fechamento', 'consumo_fiscal')),
  periodo text,
  modalidade text NOT NULL CHECK (modalidade IN ('pre_pago', 'pos_pago')),
  meio text NOT NULL CHECK (meio IN ('pix', 'boleto')),
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  vencimento date NOT NULL,
  descricao text NOT NULL,
  dados jsonb NOT NULL DEFAULT '{}',
  configuracao jsonb NOT NULL DEFAULT '{}',
  titulo_id uuid UNIQUE REFERENCES public.erp_contas_receber(id),
  status text NOT NULL DEFAULT 'aguardando_aprovacao'
    CHECK (status IN ('aguardando_aprovacao', 'emitida', 'paga', 'cancelada', 'estornada')),
  pagamento_id text UNIQUE,
  pago_em timestamptz,
  estorno_centavos bigint NOT NULL DEFAULT 0,
  divergencia text,
  erro text,
  nfse_status text NOT NULL DEFAULT 'pendente'
    CHECK (nfse_status IN ('pendente', 'emitindo', 'emitida', 'erro', 'cancelada')),
  nfse_numero text,
  bloqueio uuid,
  bloqueio_ate timestamptz,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cliente_id, referencia)
);
CREATE UNIQUE INDEX IF NOT EXISTS erp_portal_cobrancas_periodo_uidx
  ON public.erp_portal_cobrancas (cliente_id, tipo, periodo) WHERE periodo IS NOT NULL;
CREATE INDEX IF NOT EXISTS erp_portal_cobrancas_cliente_idx
  ON public.erp_portal_cobrancas (cliente_id, criado_em DESC);

CREATE TABLE IF NOT EXISTS public.erp_portal_recebidos (
  evento_id text PRIMARY KEY,
  hash text NOT NULL,
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  resposta jsonb NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.erp_portal_saida (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  evento_id text NOT NULL UNIQUE,
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  corpo text NOT NULL,
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'enviado')),
  tentativas integer NOT NULL DEFAULT 0,
  erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  enviado_em timestamptz
);
CREATE INDEX IF NOT EXISTS erp_portal_saida_pendente_idx ON public.erp_portal_saida (id) WHERE status = 'pendente';

CREATE TABLE IF NOT EXISTS public.erp_portal_resumos (
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  mes text NOT NULL CHECK (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  dados jsonb NOT NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cliente_id, mes)
);

CREATE TABLE IF NOT EXISTS public.erp_portal_precos (
  produto text PRIMARY KEY,
  preco_centavos bigint NOT NULL CHECK (preco_centavos BETWEEN 0 AND 1000000000),
  alterado_por text NOT NULL,
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.erp_portal_auditoria (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cliente_id uuid REFERENCES public.clients(id),
  cobranca_id uuid REFERENCES public.erp_portal_cobrancas(id),
  acao text NOT NULL,
  autor text NOT NULL,
  dados jsonb NOT NULL DEFAULT '{}',
  criado_em timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.erp_portal_faturas_fornecedor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  fornecedor text NOT NULL,
  numero text NOT NULL,
  mes text NOT NULL CHECK (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  despesa_id uuid NOT NULL UNIQUE REFERENCES public.erp_despesas(id),
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (fornecedor, numero)
);

CREATE TABLE IF NOT EXISTS public.erp_portal_rateios (
  fatura_id uuid NOT NULL REFERENCES public.erp_portal_faturas_fornecedor(id),
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  valor_centavos bigint NOT NULL CHECK (valor_centavos >= 0),
  PRIMARY KEY (fatura_id, cliente_id)
);

CREATE OR REPLACE FUNCTION public.erp_portal_enfileirar(p_cliente uuid, p_evento jsonb)
RETURNS void LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_id text := gen_random_uuid()::text;
BEGIN
  INSERT INTO public.erp_portal_saida(evento_id, cliente_id, corpo)
  VALUES (v_id, p_cliente, (p_evento || jsonb_build_object('evento_id', v_id, 'erp_cliente_id', p_cliente::text))::text);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_centro(p_centro text)
RETURNS uuid LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  IF p_centro IS NOT NULL AND p_centro <> '' THEN
    SELECT id INTO v_id FROM public.erp_centros_custo WHERE id::text = p_centro AND ativo;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  SELECT id INTO v_id FROM public.erp_centros_custo
   WHERE ativo AND tipo = 'indireto'
   ORDER BY (nome = 'Administrativo') DESC, nome LIMIT 1;
  IF v_id IS NULL THEN RAISE EXCEPTION 'PORTAL_SEM_CENTRO: cadastre um centro de custo indireto ativo.'; END IF;
  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_receber(p_evento jsonb, p_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_cliente uuid := (p_evento->>'erp_cliente_id')::uuid;
  v_tipo text := p_evento->>'tipo';
  v_id text := p_evento->>'evento_id';
  v_prev public.erp_portal_recebidos%ROWTYPE;
  v_config jsonb;
  v_cob public.erp_portal_cobrancas%ROWTYPE;
  v_titulo uuid;
  v_ref text;
  v_valor bigint;
  v_modalidade text;
  v_meio text;
  v_venc date;
  v_desc text;
  v_centro uuid;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_resposta jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal:' || v_cliente::text));
  SELECT * INTO v_prev FROM public.erp_portal_recebidos WHERE evento_id = v_id;
  IF FOUND THEN
    IF v_prev.hash <> p_hash THEN RAISE EXCEPTION 'PORTAL_EVENTO_CONFLITANTE'; END IF;
    RETURN v_prev.resposta || jsonb_build_object('duplicado', true);
  END IF;

  IF v_tipo = 'consumo.resumo' THEN
    INSERT INTO public.erp_portal_resumos(cliente_id, mes, dados)
    VALUES (v_cliente, p_evento->>'mes', p_evento - 'evento_id' - 'tipo')
    ON CONFLICT (cliente_id, mes) DO UPDATE SET dados = excluded.dados, atualizado_em = now();
    v_resposta := jsonb_build_object('ok', true);
  ELSIF v_tipo IN ('recarga.solicitada', 'fechamento.criado') THEN
    SELECT corpo::jsonb INTO v_config FROM public.erp_cliente_portal
     WHERE cliente_id = v_cliente AND versao = (p_evento->>'versao_configuracao')::bigint;
    IF v_config IS NULL THEN RAISE EXCEPTION 'PORTAL_CONFIGURACAO_INVALIDA'; END IF;

    v_valor := (p_evento->>'valor_centavos')::bigint;
    IF v_tipo = 'recarga.solicitada' THEN
      v_ref := p_evento->>'recarga_id';
      v_modalidade := 'pre_pago';
      v_venc := v_hoje + 3;
      v_desc := 'Recarga do portal de consultas';
    ELSE
      v_ref := p_evento->>'fechamento_id';
      v_modalidade := p_evento->>'modalidade';
      v_venc := greatest((p_evento->>'vencimento')::date, v_hoje);
      v_desc := 'Portal de consultas - fechamento ' || (p_evento->>'periodo');
    END IF;
    v_meio := p_evento->>'meio';

    SELECT * INTO v_cob FROM public.erp_portal_cobrancas WHERE cliente_id = v_cliente AND referencia = v_ref;
    IF FOUND THEN
      IF v_cob.valor_centavos <> v_valor OR v_cob.modalidade <> v_modalidade OR v_cob.meio <> v_meio
         OR v_cob.tipo <> (CASE WHEN v_tipo = 'recarga.solicitada' THEN 'recarga' ELSE 'fechamento' END) THEN
        RAISE EXCEPTION 'PORTAL_EVENTO_CONFLITANTE';
      END IF;
    ELSE
      v_centro := public.erp_portal_centro(v_config->'faturamento'->>'centro_custo');
      INSERT INTO public.erp_contas_receber (
        cliente_id, centro_custo_id, descricao, valor, vencimento, competencia, status,
        origem, parcela, quantidade_parcelas, forma_recebimento, tipo_vencimento, banco
      ) VALUES (
        v_cliente, v_centro, v_desc, v_valor / 100.0, v_venc,
        date_trunc('month', CASE WHEN v_tipo = 'fechamento.criado' THEN (p_evento->>'periodo')::date ELSE v_hoje END)::date,
        'previsto', 'Portal de consultas', 1, 1, v_meio, 'data_fixa', 'Cora'
      ) RETURNING id INTO v_titulo;

      INSERT INTO public.erp_portal_cobrancas (
        cliente_id, referencia, tipo, periodo, modalidade, meio, valor_centavos,
        vencimento, descricao, dados, configuracao, titulo_id
      ) VALUES (
        v_cliente, v_ref,
        CASE WHEN v_tipo = 'recarga.solicitada' THEN 'recarga' ELSE 'fechamento' END,
        CASE WHEN v_tipo = 'fechamento.criado' THEN p_evento->>'periodo' ELSE NULL END,
        v_modalidade, v_meio, v_valor, v_venc, v_desc, p_evento, v_config, v_titulo
      ) RETURNING * INTO v_cob;

      INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
      VALUES (v_cliente, v_cob.id, 'cobranca.criada', 'Portal de consultas', jsonb_build_object('valor_centavos', v_valor));
    END IF;
    v_resposta := jsonb_build_object('ok', true, 'cobranca_id', v_cob.id, 'erp_titulo_id', v_cob.titulo_id);
  ELSE
    RAISE EXCEPTION 'PORTAL_EVENTO_INVALIDO';
  END IF;

  INSERT INTO public.erp_portal_recebidos(evento_id, hash, cliente_id, resposta)
  VALUES (v_id, p_hash, v_cliente, v_resposta);
  RETURN v_resposta;
END;
$$;

-- Sincroniza baixas feitas pela Cora ou pelo financeiro, inclusive nas telas existentes.
CREATE OR REPLACE FUNCTION public.erp_portal_titulo_alterado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.erp_portal_cobrancas%ROWTYPE;
  v_pago bigint;
  v_pagamento text;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE titulo_id = OLD.id FOR UPDATE;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Este título pertence ao portal de consultas e não pode ser excluído.';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Somente administradores e o perfil financeiro podem alterar cobranças do portal.';
  END IF;
  IF NEW.valor IS DISTINCT FROM OLD.valor OR NEW.cliente_id IS DISTINCT FROM OLD.cliente_id
     OR NEW.origem IS DISTINCT FROM OLD.origem THEN
    RAISE EXCEPTION 'Valor, cliente e origem da cobrança do portal não podem ser alterados.';
  END IF;

  IF NEW.status = 'recebido' AND OLD.status IS DISTINCT FROM 'recebido' THEN
    IF c.tipo = 'consumo_fiscal' THEN RETURN NEW; END IF;
    v_pago := round(NEW.valor_recebido * 100)::bigint;
    IF v_pago <> c.valor_centavos OR c.status IN ('cancelada', 'estornada') THEN
      UPDATE public.erp_portal_cobrancas
         SET divergencia = 'Pagamento recebido de ' || v_pago::text || ' centavos não corresponde à cobrança. O portal não foi creditado.',
             atualizado_em = now()
       WHERE id = c.id;
    ELSE
      v_pagamento := 'erp-' || c.id::text;
      UPDATE public.erp_portal_cobrancas
         SET status = 'paga', pagamento_id = v_pagamento, pago_em = now(), erro = null, atualizado_em = now()
       WHERE id = c.id;
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'pagamento.confirmado',
        'pagamento_id', v_pagamento,
        'valor_pago_centavos', v_pago,
        'modalidade', c.modalidade,
        'referencia', c.referencia
      ));
    END IF;
    INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
    VALUES (c.cliente_id, c.id, 'pagamento.recebido', 'ERP', jsonb_build_object('valor_centavos', v_pago, 'meio', NEW.meio_recebimento));
  ELSIF NEW.status = 'cancelado' AND OLD.status IS DISTINCT FROM 'cancelado' THEN
    IF c.tipo = 'consumo_fiscal' AND current_setting('erp.portal_fiscal', true) = NEW.id::text THEN
      RETURN NEW;
    END IF;
    UPDATE public.erp_portal_cobrancas SET status = 'cancelada', atualizado_em = now() WHERE id = c.id;
    IF c.tipo <> 'consumo_fiscal' THEN
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'cobranca.cancelada', 'referencia', c.referencia,
        'motivo', coalesce(nullif(current_setting('erp.portal_motivo', true), ''), 'Cobrança cancelada no ERP')
      ));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS erp_portal_titulo_alterado ON public.erp_contas_receber;
CREATE TRIGGER erp_portal_titulo_alterado
BEFORE UPDATE OR DELETE ON public.erp_contas_receber
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_titulo_alterado();

CREATE OR REPLACE FUNCTION public.erp_portal_bloquear(p_id uuid, p_bloqueio uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE public.erp_portal_cobrancas
     SET bloqueio = p_bloqueio, bloqueio_ate = now() + interval '3 minutes'
   WHERE id = p_id AND (bloqueio IS NULL OR bloqueio_ate < now());
  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_transicao(
  p_id uuid, p_acao text, p_dados jsonb, p_autor text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  c public.erp_portal_cobrancas%ROWTYPE;
  b public.erp_boletos%ROWTYPE;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_despesa uuid;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PORTAL: cobrança não encontrada.'; END IF;

  IF p_acao = 'emitida' THEN
    IF c.status <> 'aguardando_aprovacao' THEN
      RAISE EXCEPTION 'PORTAL: a cobrança não está aguardando emissão.';
    END IF;
    UPDATE public.erp_portal_cobrancas SET status = 'emitida', erro = null, atualizado_em = now() WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'cobranca.emitida', 'referencia', c.referencia, 'erp_titulo_id', c.titulo_id::text,
      'meio', c.meio, 'vencimento', c.vencimento::text,
      'pix_emv', p_dados->'pix_emv', 'linha_digitavel', p_dados->'linha_digitavel', 'pdf_url', null
    ));

  ELSIF p_acao = 'baixa_manual' THEN
    IF c.tipo = 'consumo_fiscal' OR c.status NOT IN ('aguardando_aprovacao', 'emitida') THEN
      RAISE EXCEPTION 'PORTAL: esta cobrança não pode receber baixa manual.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_boletos WHERE conta_receber_id = c.titulo_id AND status IN ('aberto','atrasado','pago')) THEN
      RAISE EXCEPTION 'PORTAL: cancele a cobrança bancária antes de registrar pagamento manual.';
    END IF;
    UPDATE public.erp_contas_receber SET status = 'faturado' WHERE id = c.titulo_id AND status = 'previsto';
    PERFORM public.erp_baixa_manual(c.titulo_id, v_hoje, c.valor_centavos / 100.0, 'manual');

  ELSIF p_acao = 'cancelar' THEN
    IF c.status NOT IN ('aguardando_aprovacao', 'emitida') THEN
      RAISE EXCEPTION 'PORTAL: somente cobranças não pagas podem ser canceladas.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_nfse WHERE conta_receber_id = c.titulo_id AND status = 'informada') THEN
      RAISE EXCEPTION 'PORTAL: cancele a NFS-e antes de cancelar a cobrança.';
    END IF;
    PERFORM set_config('erp.portal_motivo', p_dados->>'motivo', true);
    UPDATE public.erp_contas_receber SET status = 'cancelado' WHERE id = c.titulo_id;

  ELSIF p_acao = 'estornar' THEN
    IF c.status <> 'paga' THEN RAISE EXCEPTION 'PORTAL: somente pagamentos confirmados podem ser estornados.'; END IF;
    UPDATE public.erp_portal_cobrancas
       SET status = 'estornada', estorno_centavos = c.valor_centavos, atualizado_em = now()
     WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'pagamento.estornado',
      'estorno_id', 'estorno-' || c.id::text,
      'pagamento_id', c.pagamento_id,
      'referencia', c.referencia,
      'valor_centavos', c.valor_centavos,
      'motivo', p_dados->>'motivo'
    ));
    -- Registra a saída de dinheiro da devolução já realizada no banco.
    v_despesa := public.erp_criar_despesa(
      'operacional', 'Devolução ao cliente',
      'Estorno - ' || c.descricao || ' - ' || coalesce(p_dados->>'comprovante', ''),
      (SELECT name FROM public.clients WHERE id = c.cliente_id),
      (SELECT document FROM public.clients WHERE id = c.cliente_id),
      c.valor_centavos / 100.0, v_hoje,
      public.erp_portal_centro((SELECT centro_custo_id::text FROM public.erp_contas_receber WHERE id = c.titulo_id)),
      v_hoje
    );
    UPDATE public.erp_contas_pagar SET status = 'paga', data_pagamento = v_hoje WHERE despesa_id = v_despesa;

  ELSIF p_acao = 'nfse' THEN
    UPDATE public.erp_portal_cobrancas
       SET nfse_status = 'emitida', nfse_numero = p_dados->>'numero', erro = null, atualizado_em = now()
     WHERE id = c.id;
    IF c.nfse_status <> 'emitida' OR c.nfse_numero IS DISTINCT FROM p_dados->>'numero' THEN
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'nfse.emitida', 'referencia', c.referencia,
        'numero', p_dados->>'numero', 'valor_centavos', c.valor_centavos
      ));
    END IF;
    -- O título fiscal do consumo pré-pago não gera nova cobrança nem novo recebimento.
    IF c.tipo = 'consumo_fiscal' THEN
      PERFORM set_config('erp.portal_fiscal', c.titulo_id::text, true);
      UPDATE public.erp_contas_receber SET status = 'cancelado'
       WHERE id = c.titulo_id AND status IN ('previsto', 'faturado');
      PERFORM set_config('erp.portal_fiscal', '', true);
      UPDATE public.erp_portal_cobrancas SET status = 'paga', atualizado_em = now() WHERE id = c.id;
    END IF;
  ELSE
    RAISE EXCEPTION 'PORTAL: operação inválida.';
  END IF;

  INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
  VALUES (c.cliente_id, c.id, p_acao, p_autor, coalesce(p_dados, '{}'));
  RETURN (SELECT to_jsonb(x) FROM public.erp_portal_cobrancas x WHERE x.id = c.id);
END;
$$;

-- Cria um título exclusivamente fiscal para o consumo mensal pré-pago.
-- O título é liquidado como compensação do adiantamento após a emissão da nota.
CREATE OR REPLACE FUNCTION public.erp_portal_criar_fiscal(p_cliente uuid, p_mes text, p_autor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_resumo jsonb;
  v_config jsonb;
  v_valor bigint;
  v_titulo uuid;
  c public.erp_portal_cobrancas%ROWTYPE;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal:' || p_cliente::text));
  SELECT * INTO c FROM public.erp_portal_cobrancas
   WHERE cliente_id = p_cliente AND tipo = 'consumo_fiscal' AND periodo = p_mes;
  IF FOUND THEN RETURN to_jsonb(c); END IF;

  SELECT dados INTO v_resumo FROM public.erp_portal_resumos WHERE cliente_id = p_cliente AND mes = p_mes;
  IF v_resumo IS NULL THEN RAISE EXCEPTION 'PORTAL: resumo do mês não encontrado.'; END IF;
  SELECT corpo::jsonb INTO v_config FROM public.erp_cliente_portal
   WHERE cliente_id = p_cliente AND (corpo::jsonb->>'vigente_desde')::timestamptz <= now()
   ORDER BY versao DESC LIMIT 1;
  IF v_config IS NULL THEN RAISE EXCEPTION 'PORTAL: configuração não encontrada.'; END IF;

  v_valor := coalesce((v_resumo->>'consumido_pre_pago_centavos')::bigint, 0);
  IF v_valor <= 0 THEN RAISE EXCEPTION 'PORTAL: não há consumo pré-pago neste mês.'; END IF;

  INSERT INTO public.erp_contas_receber (
    cliente_id, centro_custo_id, descricao, valor, vencimento, competencia, status,
    origem, parcela, quantidade_parcelas, forma_recebimento, tipo_vencimento, banco
  ) VALUES (
    p_cliente, public.erp_portal_centro(v_config->'faturamento'->>'centro_custo'),
    'Portal de consultas - consumo pré-pago ' || p_mes, v_valor / 100.0, v_hoje,
    (p_mes || '-01')::date, 'previsto', 'Portal de consultas', 1, 1,
    'pix', 'data_fixa', 'Cora'
  ) RETURNING id INTO v_titulo;

  INSERT INTO public.erp_portal_cobrancas(
    cliente_id, referencia, tipo, periodo, modalidade, meio, valor_centavos,
    vencimento, descricao, dados, configuracao, titulo_id, status
  ) VALUES (
    p_cliente, 'consumo-' || p_mes, 'consumo_fiscal', p_mes, 'pre_pago', 'pix', v_valor,
    v_hoje, 'Portal de consultas - consumo pré-pago ' || p_mes, v_resumo, v_config, v_titulo, 'emitida'
  ) RETURNING * INTO c;

  INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor)
  VALUES (p_cliente, c.id, 'consumo_fiscal.criado', p_autor);
  RETURN to_jsonb(c);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_registrar_fornecedor(p_dados jsonb, p_autor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_fornecedor text := p_dados->>'fornecedor';
  v_mes text := p_dados->>'mes';
  v_valor bigint := (p_dados->>'valor_centavos')::bigint;
  v_despesa uuid;
  v_fatura uuid;
  v_total numeric;
  v_restante bigint;
  v_parte bigint;
  v_n integer;
  v_i integer := 0;
  r record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_fornecedor'));
  IF EXISTS (SELECT 1 FROM public.erp_portal_faturas_fornecedor WHERE fornecedor = v_fornecedor AND numero = p_dados->>'numero') THEN
    RAISE EXCEPTION 'PORTAL: esta fatura do fornecedor já foi registrada.';
  END IF;

  v_despesa := public.erp_criar_despesa(
    'operacional', 'Consultas cadastrais',
    'Fatura ' || (p_dados->>'numero') || ' - ' || v_fornecedor || ' - ' || v_mes,
    v_fornecedor, NULL, v_valor / 100.0, (v_mes || '-01')::date,
    (p_dados->>'centro_custo')::uuid, (p_dados->>'vencimento')::date
  );
  INSERT INTO public.erp_portal_faturas_fornecedor(fornecedor, numero, mes, valor_centavos, despesa_id)
  VALUES (v_fornecedor, p_dados->>'numero', v_mes, v_valor, v_despesa)
  RETURNING id INTO v_fatura;

  SELECT coalesce(sum((x->>'custo_centavos')::numeric), 0), count(DISTINCT s.cliente_id)
    INTO v_total, v_n
    FROM public.erp_portal_resumos s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
   WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
     AND (x->>'custo_centavos')::numeric > 0;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'PORTAL: não há custos deste fornecedor no resumo do mês para distribuir a fatura.';
  END IF;

  v_restante := v_valor;
  SELECT count(*) INTO v_n FROM (
    SELECT s.cliente_id
    FROM public.erp_portal_resumos s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
    WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
    GROUP BY s.cliente_id HAVING sum((x->>'custo_centavos')::numeric) > 0
  ) q;

  FOR r IN
    SELECT s.cliente_id, sum((x->>'custo_centavos')::numeric) AS custo
    FROM public.erp_portal_resumos s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
    WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
    GROUP BY s.cliente_id HAVING sum((x->>'custo_centavos')::numeric) > 0
    ORDER BY s.cliente_id
  LOOP
    v_i := v_i + 1;
    IF v_i = v_n THEN v_parte := v_restante;
    ELSE v_parte := floor(v_valor * r.custo / v_total)::bigint;
    END IF;
    v_restante := v_restante - v_parte;
    INSERT INTO public.erp_portal_rateios(fatura_id, cliente_id, valor_centavos)
    VALUES (v_fatura, r.cliente_id, v_parte);
  END LOOP;

  INSERT INTO public.erp_portal_auditoria(acao, autor, dados)
  VALUES ('fornecedor.fatura', p_autor, p_dados);
  RETURN jsonb_build_object('id', v_fatura, 'despesa_id', v_despesa);
END;
$$;


-- Permite encerrar somente o título auxiliar da NFS-e de consumo pré-pago,
-- preservando a versão instalada da proteção dos títulos.
DO $$
DECLARE
  def text;
  alvo text := 'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' THEN';
BEGIN
  def := pg_get_functiondef('public.erp_titulo_guard()'::regprocedure);
  IF position('erp.portal_fiscal' in def) = 0 THEN
    IF position(alvo in def) = 0 THEN
      RAISE EXCEPTION 'Proteção de títulos não reconhecida. Confira as migrações anteriores.';
    END IF;
    def := replace(def, alvo,
      'IF OLD.status = ''faturado'' AND NEW.status = ''cancelado'' AND NOT (' ||
      'coalesce(current_setting(''erp.portal_fiscal'', true), '''') = NEW.id::text AND EXISTS (' ||
      'SELECT 1 FROM public.erp_portal_cobrancas pc WHERE pc.titulo_id = NEW.id AND pc.tipo = ''consumo_fiscal'')) THEN');
    EXECUTE def;
  END IF;
END $$;

-- O registro fiscal do consumo pré-pago nunca gera cobrança bancária.
CREATE OR REPLACE FUNCTION public.erp_portal_boleto_fiscal()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.erp_portal_cobrancas
             WHERE titulo_id = NEW.conta_receber_id AND (tipo = 'consumo_fiscal' OR status IN ('cancelada','estornada'))) THEN
    RAISE EXCEPTION 'Este título do portal não permite emissão de cobrança bancária.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_portal_boleto_fiscal ON public.erp_boletos;
CREATE TRIGGER erp_portal_boleto_fiscal BEFORE INSERT ON public.erp_boletos
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_boleto_fiscal();

-- Sincroniza NFS-e emitida ou cancelada pelas telas existentes do ERP.
CREATE OR REPLACE FUNCTION public.erp_portal_nfse_alterada()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.erp_portal_cobrancas%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE titulo_id = NEW.conta_receber_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.status = 'informada' AND (c.nfse_status <> 'emitida' OR c.nfse_numero IS DISTINCT FROM NEW.numero) THEN
    PERFORM public.erp_portal_transicao(c.id, 'nfse', jsonb_build_object('numero', NEW.numero), 'ERP');
  ELSIF NEW.status = 'cancelada' AND c.nfse_status = 'emitida' AND c.nfse_numero = NEW.numero THEN
    UPDATE public.erp_portal_cobrancas SET nfse_status = 'cancelada', atualizado_em = now() WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'nfse.cancelada', 'referencia', c.referencia, 'numero', NEW.numero));
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_portal_nfse_alterada ON public.erp_nfse;
CREATE TRIGGER erp_portal_nfse_alterada AFTER INSERT OR UPDATE ON public.erp_nfse
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_nfse_alterada();

-- Recebimento manual para quitar dívida gerada por estorno.
CREATE OR REPLACE FUNCTION public.erp_portal_regularizar(p_cliente uuid, p_dados jsonb, p_autor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_titulo uuid;
  v_id text := gen_random_uuid()::text;
  v_valor bigint := (p_dados->>'valor_centavos')::bigint;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  IF v_valor IS NULL OR v_valor <= 0 THEN RAISE EXCEPTION 'PORTAL: valor inválido.'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal:' || p_cliente::text));
  IF EXISTS (SELECT 1 FROM public.erp_portal_auditoria
             WHERE cliente_id = p_cliente AND acao = 'regularizar'
               AND dados->>'comprovante' = p_dados->>'comprovante') THEN
    RAISE EXCEPTION 'PORTAL: este comprovante já foi registrado.';
  END IF;
  INSERT INTO public.erp_contas_receber (
    cliente_id, centro_custo_id, descricao, valor, vencimento, competencia, status,
    origem, parcela, quantidade_parcelas, forma_recebimento, tipo_vencimento, banco
  ) VALUES (
    p_cliente, public.erp_portal_centro(NULL), 'Portal de consultas - regularização de estorno',
    v_valor / 100.0, v_hoje, date_trunc('month', v_hoje)::date, 'previsto',
    'Portal de consultas', 1, 1, 'outro', 'data_fixa', 'Cora'
  ) RETURNING id INTO v_titulo;
  UPDATE public.erp_contas_receber SET status = 'faturado' WHERE id = v_titulo;
  PERFORM public.erp_baixa_manual(v_titulo, v_hoje, v_valor / 100.0, 'manual');
  PERFORM public.erp_portal_enfileirar(p_cliente, jsonb_build_object(
    'tipo', 'divida.regularizada', 'regularizacao_id', v_id,
    'valor_centavos', v_valor, 'motivo', p_dados->>'motivo'));
  INSERT INTO public.erp_portal_auditoria(cliente_id, acao, autor, dados)
  VALUES (p_cliente, 'regularizar', p_autor, p_dados || jsonb_build_object('titulo_id', v_titulo));
  RETURN jsonb_build_object('titulo_id', v_titulo);
END $$;


-- Atualiza a tabela padrão e gera novas versões para os clientes que a utilizam.
CREATE OR REPLACE FUNCTION public.erp_portal_salvar_precos(p_precos jsonb, p_autor text, p_cliente uuid)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  r record;
  v_evento jsonb;
  v_produtos jsonb;
  v_nova bigint;
  v_alterados integer := 0;
  v_agendados jsonb := '[]'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_precos'));
  FOR r IN SELECT key AS produto, value::text::bigint AS preco FROM jsonb_each(p_precos) LOOP
    INSERT INTO public.erp_portal_precos(produto, preco_centavos, alterado_por)
    VALUES (r.produto, r.preco, p_autor)
    ON CONFLICT (produto) DO UPDATE SET preco_centavos = excluded.preco_centavos,
      alterado_por = excluded.alterado_por, atualizado_em = now();
  END LOOP;

  FOR r IN
    SELECT DISTINCT ON (cp.cliente_id) cp.*
    FROM public.erp_cliente_portal cp
    ORDER BY cp.cliente_id, cp.versao DESC
  LOOP
    PERFORM 1 FROM public.clients WHERE id = r.cliente_id FOR UPDATE;
    SELECT corpo::jsonb, versao INTO v_evento, v_nova
      FROM public.erp_cliente_portal WHERE cliente_id = r.cliente_id
      ORDER BY versao DESC LIMIT 1;
    SELECT coalesce(jsonb_agg(
      CASE WHEN (x->>'usar_preco_padrao')::boolean IS TRUE AND pr.produto IS NOT NULL
        THEN x || jsonb_build_object('preco_centavos', pr.preco_centavos)
        ELSE x END ORDER BY ord), '[]'::jsonb)
      INTO v_produtos
      FROM jsonb_array_elements(v_evento->'produtos') WITH ORDINALITY AS t(x, ord)
      LEFT JOIN public.erp_portal_precos pr ON pr.produto = x->>'produto';
    IF v_produtos IS DISTINCT FROM v_evento->'produtos' THEN
      IF (v_evento->>'vigente_desde')::timestamptz > now() THEN
        v_agendados := v_agendados || jsonb_build_array((SELECT name FROM public.clients WHERE id = r.cliente_id));
        CONTINUE;
      END IF;
      v_nova := greatest(v_nova, coalesce((SELECT versao_portal FROM public.erp_cliente_portal
                  WHERE cliente_id = r.cliente_id AND versao = v_nova), 0)) + 1;
      UPDATE public.erp_cliente_portal SET status = 'substituido'
       WHERE cliente_id = r.cliente_id AND status = 'pendente';
      INSERT INTO public.erp_cliente_portal(cliente_id, versao, corpo, alterado_por, alterado_por_nome)
      VALUES (
        r.cliente_id, v_nova,
        (v_evento || jsonb_build_object(
          'produtos', v_produtos, 'evento_id', gen_random_uuid()::text, 'versao', v_nova,
          'vigente_desde', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        ))::text,
        r.alterado_por, p_autor
      );
      v_alterados := v_alterados + 1;
    END IF;
  END LOOP;
  INSERT INTO public.erp_portal_auditoria(cliente_id, acao, autor, dados)
  VALUES (p_cliente, 'precos.padrao', p_autor, jsonb_build_object('precos', p_precos, 'clientes_alterados', v_alterados));
  RETURN jsonb_build_object('clientes_alterados', v_alterados, 'agendados', v_agendados);
END $$;

DO $$
DECLARE t text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'erp_portal_cobrancas','erp_portal_recebidos','erp_portal_saida','erp_portal_resumos',
    'erp_portal_precos','erp_portal_auditoria','erp_portal_faturas_fornecedor','erp_portal_rateios'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO service_role', t);
  END LOOP;
  FOR f IN
    SELECT p.oid::regprocedure AS assinatura
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE 'erp_portal_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.assinatura);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.assinatura);
  END LOOP;
END $$;

-- Transação individual substituída pela transação única deste arquivo.
-- Atualização do cache da API feita ao final deste arquivo.

-- ===== 9/9: sql/portal-global.sql =====

-- Parâmetros globais do portal de consultas e faturamento mensal da Acesys.
-- Execute depois de sql/portal-consultas.sql e sql/portal-cobranca.sql.
-- Pode ser executado novamente. Não exclui configurações, cobranças ou títulos anteriores.

-- Transação individual substituída pela transação única deste arquivo.

SELECT pg_advisory_xact_lock(hashtext('erp_portal_global'));

CREATE TABLE IF NOT EXISTS public.erp_portal_global (
  versao bigint PRIMARY KEY CHECK (versao >= 1),
  configuracao jsonb NOT NULL CHECK (jsonb_typeof(configuracao) = 'object'),
  corpo text NOT NULL CHECK (jsonb_typeof(corpo::jsonb) = 'object'),
  vigente_desde timestamptz NOT NULL,
  cliente_id uuid REFERENCES public.clients(id) ON DELETE RESTRICT,
  alterado_por uuid NOT NULL,
  alterado_por_nome text NOT NULL DEFAULT '',
  criado_em timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'aplicado', 'agendado', 'ignorado', 'substituido')),
  erro text,
  enviado_em timestamptz,
  ultima_tentativa_em timestamptz
);

CREATE TABLE IF NOT EXISTS public.erp_portal_global_arquivo (
  origem text NOT NULL,
  chave text NOT NULL,
  dados jsonb NOT NULL,
  arquivado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (origem, chave)
);

CREATE TABLE IF NOT EXISTS public.erp_portal_global_meses (
  mes text PRIMARY KEY CHECK (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  revisao bigint NOT NULL CHECK (revisao >= 1),
  fechado boolean NOT NULL DEFAULT false,
  dados jsonb NOT NULL,
  calculo jsonb NOT NULL,
  saldo_seguinte jsonb NOT NULL DEFAULT '[]',
  cobranca_id uuid REFERENCES public.erp_portal_cobrancas(id),
  atualizado_em timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.erp_portal_cobrancas
  ADD COLUMN IF NOT EXISTS contrato integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS valor_liquido_centavos bigint,
  ADD COLUMN IF NOT EXISTS liberada boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS split_cbs_centavos bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS split_ibs_centavos bigint NOT NULL DEFAULT 0;

DROP INDEX IF EXISTS public.erp_portal_cobrancas_periodo_uidx;
CREATE UNIQUE INDEX erp_portal_cobrancas_periodo_uidx
  ON public.erp_portal_cobrancas (cliente_id, tipo, periodo)
  WHERE periodo IS NOT NULL AND NOT liberada;
CREATE UNIQUE INDEX IF NOT EXISTS erp_portal_global_cobranca_mes_uidx
  ON public.erp_portal_cobrancas (periodo)
  WHERE contrato = 2 AND periodo IS NOT NULL AND NOT liberada;

CREATE TABLE IF NOT EXISTS public.erp_portal_global_notas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conta_receber_id uuid NOT NULL REFERENCES public.erp_contas_receber(id),
  chave text NOT NULL,
  numero text NOT NULL,
  dados jsonb NOT NULL,
  xml text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conta_receber_id, chave)
);

CREATE TABLE IF NOT EXISTS public.erp_portal_global_comprovantes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cobranca_id uuid NOT NULL REFERENCES public.erp_portal_cobrancas(id),
  tipo text NOT NULL CHECK (tipo IN ('retencao', 'split_payment', 'recolhimento_direto')),
  tributo text NOT NULL,
  valor_centavos bigint NOT NULL CHECK (valor_centavos > 0),
  comprovante text NOT NULL,
  autor text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cobranca_id, tipo, tributo, comprovante)
);

ALTER TABLE public.erp_portal_faturas_fornecedor
  ADD COLUMN IF NOT EXISTS fiscal jsonb NOT NULL DEFAULT '{}';

ALTER TABLE public.erp_portal_global DROP CONSTRAINT IF EXISTS erp_portal_global_status_check;
ALTER TABLE public.erp_portal_global ADD CONSTRAINT erp_portal_global_status_check
  CHECK (status IN ('pendente', 'aplicado', 'agendado', 'ignorado', 'substituido', 'local'));

-- Configurações iniciais inativas, ainda sem pagador, ficam somente no ERP.
UPDATE public.erp_portal_global SET status = 'local', erro = null
 WHERE status = 'pendente' AND cliente_id IS NULL;

-- Arquiva o estado anterior, inclusive o status de envio, antes de desativar a configuração por cliente.
INSERT INTO public.erp_portal_global_arquivo(origem, chave, dados)
SELECT 'erp_cliente_portal', cliente_id::text || ':' || versao::text, to_jsonb(c)
FROM public.erp_cliente_portal c
ON CONFLICT DO NOTHING;
INSERT INTO public.erp_portal_global_arquivo(origem, chave, dados)
SELECT 'erp_portal_precos', produto, to_jsonb(p)
FROM public.erp_portal_precos p
ON CONFLICT DO NOTHING;

UPDATE public.erp_cliente_portal
   SET status = 'substituido', erro = 'Configuração por cliente substituída pelos parâmetros globais.'
 WHERE status = 'pendente';

CREATE OR REPLACE FUNCTION public.erp_portal_global_somente_leitura()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'PORTAL: a configuração por cliente foi arquivada. Use os parâmetros globais do portal de consultas.';
END $$;

DROP TRIGGER IF EXISTS erp_portal_global_somente_leitura ON public.erp_cliente_portal;
CREATE TRIGGER erp_portal_global_somente_leitura
BEFORE INSERT OR UPDATE OR DELETE ON public.erp_cliente_portal
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_global_somente_leitura();

DROP TRIGGER IF EXISTS erp_portal_global_somente_leitura ON public.erp_portal_precos;
CREATE TRIGGER erp_portal_global_somente_leitura
BEFORE INSERT OR UPDATE OR DELETE ON public.erp_portal_precos
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_global_somente_leitura();

REVOKE ALL ON FUNCTION public.erp_salvar_cliente_portal(uuid, bigint, jsonb, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.erp_portal_salvar_precos(jsonb, text, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.erp_cliente_portal_tipo()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_cliente uuid;
BEGIN
  IF OLD.cliente AND NOT NEW.cliente THEN
    SELECT cliente_id INTO v_cliente FROM public.erp_portal_global
     WHERE vigente_desde <= now()
     ORDER BY vigente_desde DESC, versao DESC LIMIT 1;
    IF v_cliente = OLD.id OR EXISTS (
      SELECT 1 FROM public.erp_portal_global g
       WHERE g.cliente_id = OLD.id AND g.vigente_desde > now()
    ) OR EXISTS (
      SELECT 1 FROM public.erp_portal_cobrancas c
       WHERE c.cliente_id = OLD.id AND c.status IN ('aguardando_aprovacao', 'emitida')
    ) THEN
      RAISE EXCEPTION 'Este cadastro é o pagador do portal de consultas ou possui cobranças em aberto.';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.erp_portal_global_salvar(
  p_versao_esperada bigint, p_config jsonb, p_evento jsonb, p_usuario uuid, p_nome text
) RETURNS SETOF public.erp_portal_global
LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_atual bigint;
  v_nova bigint;
  v_cliente uuid := nullif(p_config->'pagador'->>'erp_cliente_id', '')::uuid;
  v_config jsonb := p_config;
  v_evento jsonb := p_evento;
  v_agora text := to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_cliente_ok boolean;
  v_pagador uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_global'));
  IF NOT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = p_usuario AND role IN ('admin', 'financeiro')) THEN
    RAISE EXCEPTION 'PORTAL_SEM_PERMISSAO';
  END IF;
  SELECT coalesce(max(versao), 0) INTO v_atual FROM public.erp_portal_global;
  IF p_versao_esperada IS DISTINCT FROM v_atual THEN RAISE EXCEPTION 'PORTAL_CONFLITO'; END IF;
  IF v_cliente IS NOT NULL THEN
    SELECT cliente INTO v_cliente_ok FROM public.clients WHERE id = v_cliente FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'PORTAL_CLIENTE_NAO_ENCONTRADO'; END IF;
    IF NOT coalesce(v_cliente_ok, false) THEN RAISE EXCEPTION 'PORTAL_NAO_CLIENTE'; END IF;
  END IF;
  -- O portal fica vinculado à Acesys informada na primeira configuração enviada.
  SELECT g.cliente_id INTO v_pagador FROM public.erp_portal_global g
   WHERE g.cliente_id IS NOT NULL
   ORDER BY (g.status IN ('aplicado', 'agendado')) DESC, g.versao DESC LIMIT 1;
  IF v_pagador IS NOT NULL AND v_cliente IS NULL THEN
    RAISE EXCEPTION 'PORTAL: Mantenha a Acesys como pagadora. Para suspender as consultas, desative o portal.';
  END IF;
  IF v_pagador IS NOT NULL AND v_cliente IS DISTINCT FROM v_pagador THEN
    RAISE EXCEPTION 'PORTAL: O portal já está vinculado a outro cadastro da Acesys. Mantenha o mesmo pagador.';
  END IF;
  IF v_cliente IS NULL AND (v_config->>'vigente_desde')::timestamptz > clock_timestamp() THEN
    RAISE EXCEPTION 'PORTAL: escolha a Acesys antes de agendar uma configuração.';
  END IF;
  IF v_cliente IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.erp_portal_global g
     WHERE g.cliente_id IS NULL AND g.vigente_desde > clock_timestamp()
  ) THEN
    RAISE EXCEPTION 'PORTAL: existe uma configuração agendada sem pagador.';
  END IF;

  v_nova := v_atual + 1;
  IF (v_config->>'vigente_desde')::timestamptz <= clock_timestamp() THEN
    v_config := jsonb_set(v_config, '{vigente_desde}', to_jsonb(v_agora));
  END IF;
  v_evento := v_evento || jsonb_build_object(
    'evento_id', gen_random_uuid()::text,
    'tipo', 'global.configuracao_alterada',
    'contrato', 2,
    'versao', v_nova,
    'vigente_desde', v_config->>'vigente_desde'
  );
  INSERT INTO public.erp_portal_auditoria(cliente_id, acao, autor, dados)
  VALUES (v_cliente, 'global.configuracao', coalesce(p_nome, p_usuario::text), jsonb_build_object('versao', v_nova));
  RETURN QUERY INSERT INTO public.erp_portal_global(versao, configuracao, corpo, vigente_desde, cliente_id, alterado_por, alterado_por_nome, status)
  VALUES (v_nova, v_config, v_evento::text, (v_config->>'vigente_desde')::timestamptz, v_cliente, p_usuario, coalesce(p_nome, ''),
          CASE WHEN v_cliente IS NULL THEN 'local' ELSE 'pendente' END)
  RETURNING *;
END $$;

-- O servidor calcula os valores; esta função grava o fechamento de forma atômica.
CREATE OR REPLACE FUNCTION public.erp_portal_global_receber(
  p_evento jsonb, p_hash text, p_calculo jsonb, p_config jsonb, p_controle jsonb
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_cliente uuid := (p_evento->>'erp_cliente_id')::uuid;
  v_id text := p_evento->>'evento_id';
  v_mes text := p_evento->>'mes';
  v_revisao bigint := (p_evento->>'revisao')::bigint;
  v_fechado boolean := (p_evento->>'fechado')::boolean;
  v_prev public.erp_portal_recebidos%ROWTYPE;
  v_atual public.erp_portal_global_meses%ROWTYPE;
  v_anterior public.erp_portal_global_meses%ROWTYPE;
  v_cob public.erp_portal_cobrancas%ROWTYPE;
  v_titulo uuid;
  v_ref text;
  v_n integer;
  v_bruto bigint := (p_calculo->'fiscal'->>'valor_bruto_centavos')::bigint;
  v_liquido bigint := (p_calculo->'fiscal'->>'valor_liquido_centavos')::bigint;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_proximo date;
  v_venc date;
  v_desc text;
  v_resposta jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_global'));
  SELECT * INTO v_prev FROM public.erp_portal_recebidos WHERE evento_id = v_id;
  IF FOUND THEN
    IF v_prev.hash <> p_hash THEN RAISE EXCEPTION 'PORTAL_EVENTO_CONFLITANTE'; END IF;
    RETURN v_prev.resposta || jsonb_build_object('duplicado', true);
  END IF;

  SELECT * INTO v_atual FROM public.erp_portal_global_meses WHERE mes = v_mes FOR UPDATE;
  IF FOUND THEN
    IF v_atual.fechado THEN RAISE EXCEPTION 'PORTAL: o mês % já foi fechado.', v_mes; END IF;
    IF v_revisao <= v_atual.revisao THEN RAISE EXCEPTION 'PORTAL: envie uma revisão maior que a anterior.'; END IF;
  END IF;

  IF v_fechado THEN
    IF v_mes >= to_char(v_hoje, 'YYYY-MM') THEN
      RAISE EXCEPTION 'PORTAL: o fechamento só pode ocorrer depois do encerramento do mês.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_portal_global_meses WHERE mes > v_mes AND fechado) THEN
      RAISE EXCEPTION 'PORTAL: já existe um mês posterior fechado.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_portal_global_meses WHERE mes < v_mes AND NOT fechado) THEN
      RAISE EXCEPTION 'PORTAL: feche primeiro os meses anteriores que possuem resumo.';
    END IF;
    SELECT * INTO v_anterior FROM public.erp_portal_global_meses
     WHERE mes < v_mes AND fechado ORDER BY mes DESC LIMIT 1;
    IF coalesce(v_anterior.mes, '') <> coalesce(p_controle->>'anterior_mes', '')
       OR coalesce(v_anterior.revisao, 0) <> coalesce((p_controle->>'anterior_revisao')::bigint, 0)
       OR coalesce(v_anterior.saldo_seguinte, '[]') <> coalesce(p_controle->'anterior_saldo', '[]')
       OR (SELECT coalesce(max(versao), 0) FROM public.erp_portal_global) <> (p_controle->>'ultima_versao')::bigint THEN
      RAISE EXCEPTION 'PORTAL_RECALCULAR';
    END IF;

    IF v_bruto > 0 THEN
      IF v_liquido <= 0 OR v_liquido > v_bruto THEN
        RAISE EXCEPTION 'PORTAL: o valor líquido da cobrança deve ser maior que zero e não pode superar o bruto.';
      END IF;
      SELECT count(*) INTO v_n FROM public.erp_portal_cobrancas
       WHERE contrato = 2 AND dados->>'mes' = v_mes;
      v_ref := 'global-' || v_mes || CASE WHEN v_n > 0 THEN '-' || (v_n + 1)::text ELSE '' END;
      v_proximo := ((v_mes || '-01')::date + interval '1 month')::date;
      v_venc := greatest(v_hoje, v_proximo + least(
        (p_config->'faturamento'->>'dia_vencimento')::integer,
        extract(day from (v_proximo + interval '1 month' - interval '1 day'))::integer
      ) - 1);
      v_desc := 'Portal de consultas - faturamento mensal ' || v_mes;

      INSERT INTO public.erp_contas_receber (
        cliente_id, centro_custo_id, descricao, valor, vencimento, competencia, status,
        origem, parcela, quantidade_parcelas, forma_recebimento, tipo_vencimento, banco
      ) VALUES (
        v_cliente, public.erp_portal_centro(p_config->'faturamento'->>'centro_custo'),
        v_desc, v_bruto / 100.0, v_venc, (v_mes || '-01')::date,
        'previsto', 'Portal de consultas', 1, 1, p_config->'faturamento'->>'meio', 'data_fixa', 'Cora'
      ) RETURNING id INTO v_titulo;

      INSERT INTO public.erp_portal_cobrancas (
        cliente_id, referencia, tipo, periodo, modalidade, meio, valor_centavos,
        vencimento, descricao, dados, configuracao, titulo_id, contrato, valor_liquido_centavos
      ) VALUES (
        v_cliente, v_ref, 'fechamento', v_mes, 'pos_pago', p_config->'faturamento'->>'meio',
        v_bruto, v_venc, v_desc, p_calculo || jsonb_build_object('mes', v_mes, 'contrato', 2),
        p_config, v_titulo, 2, v_liquido
      ) RETURNING * INTO v_cob;

      INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
      VALUES (v_cliente, v_cob.id, 'cobranca.criada', 'Portal de consultas',
        jsonb_build_object('mes', v_mes, 'valor_centavos', v_bruto, 'valor_liquido_centavos', v_liquido));
    END IF;
  END IF;

  INSERT INTO public.erp_portal_global_meses(mes, cliente_id, revisao, fechado, dados, calculo, saldo_seguinte, cobranca_id)
  VALUES (
    v_mes, v_cliente, v_revisao, v_fechado, p_evento - 'evento_id' - 'tipo', p_calculo,
    CASE WHEN v_fechado THEN coalesce(p_calculo->'saldo_seguinte', '[]') ELSE '[]'::jsonb END,
    v_cob.id
  )
  ON CONFLICT (mes) DO UPDATE SET
    cliente_id = excluded.cliente_id, revisao = excluded.revisao, fechado = excluded.fechado,
    dados = excluded.dados, calculo = excluded.calculo, saldo_seguinte = excluded.saldo_seguinte,
    cobranca_id = excluded.cobranca_id, atualizado_em = clock_timestamp();

  v_resposta := jsonb_build_object(
    'ok', true, 'mes', v_mes, 'revisao', v_revisao,
    'cobranca_id', v_cob.id, 'erp_titulo_id', v_cob.titulo_id, 'referencia', v_cob.referencia,
    'vendas_centavos', (p_calculo->>'vendas_centavos')::bigint,
    'participacao_acesys_centavos', (p_calculo->>'participacao_acesys_centavos')::bigint,
    'valor_bruto_centavos', greatest(v_bruto, 0),
    'retencoes_centavos', coalesce((p_calculo->'fiscal'->>'retencoes_centavos')::bigint, 0),
    'valor_liquido_centavos', greatest(v_liquido, 0)
  );
  INSERT INTO public.erp_portal_recebidos(evento_id, hash, cliente_id, resposta)
  VALUES (v_id, p_hash, v_cliente, v_resposta);
  RETURN v_resposta;
END $$;

CREATE OR REPLACE FUNCTION public.erp_portal_global_liberar(p_mes text, p_autor text, p_motivo text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  m public.erp_portal_global_meses%ROWTYPE;
  c public.erp_portal_cobrancas%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_global'));
  SELECT * INTO m FROM public.erp_portal_global_meses WHERE mes = p_mes FOR UPDATE;
  IF NOT FOUND OR NOT m.fechado THEN RAISE EXCEPTION 'PORTAL: o mês não está fechado.'; END IF;
  IF EXISTS (SELECT 1 FROM public.erp_portal_global_meses WHERE mes > p_mes AND fechado) THEN
    RAISE EXCEPTION 'PORTAL: já existe um mês posterior fechado.';
  END IF;
  IF m.cobranca_id IS NOT NULL THEN
    SELECT * INTO c FROM public.erp_portal_cobrancas WHERE id = m.cobranca_id FOR UPDATE;
    IF c.status <> 'cancelada' THEN RAISE EXCEPTION 'PORTAL: cancele a cobrança antes de liberar o mês.'; END IF;
    IF c.nfse_status IN ('emitida', 'emitindo') OR EXISTS (
      SELECT 1 FROM public.erp_nfse WHERE conta_receber_id = c.titulo_id AND status = 'informada'
    ) THEN RAISE EXCEPTION 'PORTAL: cancele a NFS-e antes de liberar o mês.'; END IF;
    UPDATE public.erp_portal_cobrancas SET liberada = true WHERE id = c.id;
  END IF;
  UPDATE public.erp_portal_global_meses
     SET fechado = false, cobranca_id = null, saldo_seguinte = '[]', atualizado_em = clock_timestamp()
   WHERE mes = p_mes;
  INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
  VALUES (m.cliente_id, m.cobranca_id, 'global.mes_liberado', p_autor, jsonb_build_object('mes', p_mes, 'motivo', p_motivo));
  RETURN jsonb_build_object('ok', true);
END $$;

-- Impede novas cobranças da integração anterior, inclusive por chamadas diretas ao banco.
CREATE OR REPLACE FUNCTION public.erp_portal_receber(p_evento jsonb, p_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'PORTAL: a integração por cliente foi encerrada. Envie o consumo mensal agregado.';
END $$;
-- Transação individual substituída pela transação única deste arquivo.

-- Transação individual substituída pela transação única deste arquivo.

-- Registra a separação comprovada de CBS e IBS. O Pix ou boleto continua cobrando
-- o valor líquido das retenções; a separação ocorre na liquidação.
CREATE OR REPLACE FUNCTION public.erp_portal_global_split(
  p_id uuid, p_cbs bigint, p_ibs bigint, p_comprovante text, p_autor text, p_tipo text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  c public.erp_portal_cobrancas%ROWTYPE;
  t public.erp_contas_receber%ROWTYPE;
  v_pago bigint;
  v_pagamento text;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR c.contrato <> 2 THEN RAISE EXCEPTION 'PORTAL: cobrança mensal da Acesys não encontrada.'; END IF;
  IF c.status NOT IN ('aguardando_aprovacao', 'emitida') THEN
    RAISE EXCEPTION 'PORTAL: o split payment só pode ser registrado antes de concluir o pagamento.';
  END IF;
  IF p_cbs IS NULL OR p_ibs IS NULL OR p_cbs < 0 OR p_ibs < 0 OR p_cbs + p_ibs <= 0 THEN
    RAISE EXCEPTION 'PORTAL: informe os valores de CBS e IBS separados.';
  END IF;
  IF p_cbs > coalesce((c.dados->'fiscal'->>'cbs')::bigint, 0)
     OR p_ibs > coalesce((c.dados->'fiscal'->>'ibs')::bigint, 0)
     OR coalesce((c.dados->'fiscal'->'periodo'->>'cbs_efetivo')::boolean, false) IS NOT TRUE
     OR coalesce(c.dados->'fiscal'->'periodo'->>'regime_ahr', '') IN ('simples_iii', 'simples_v') THEN
    RAISE EXCEPTION 'PORTAL: o valor separado supera a CBS ou o IBS efetivamente devidos nesta cobrança.';
  END IF;
  IF p_cbs + p_ibs >= c.valor_liquido_centavos THEN RAISE EXCEPTION 'PORTAL: valor separado inválido.'; END IF;
  IF p_comprovante IS NULL OR btrim(p_comprovante) = '' THEN RAISE EXCEPTION 'PORTAL: informe o comprovante do split payment.'; END IF;
  IF p_tipo NOT IN ('split_payment', 'recolhimento_direto') THEN RAISE EXCEPTION 'PORTAL: tipo de recolhimento inválido.'; END IF;

  DELETE FROM public.erp_portal_global_comprovantes
   WHERE cobranca_id = c.id AND tipo IN ('split_payment', 'recolhimento_direto');
  IF p_cbs > 0 THEN
    INSERT INTO public.erp_portal_global_comprovantes(cobranca_id, tipo, tributo, valor_centavos, comprovante, autor)
    VALUES (c.id, p_tipo, 'cbs', p_cbs, p_comprovante, p_autor);
  END IF;
  IF p_ibs > 0 THEN
    INSERT INTO public.erp_portal_global_comprovantes(cobranca_id, tipo, tributo, valor_centavos, comprovante, autor)
    VALUES (c.id, p_tipo, 'ibs', p_ibs, p_comprovante, p_autor);
  END IF;
  UPDATE public.erp_portal_cobrancas SET split_cbs_centavos = p_cbs, split_ibs_centavos = p_ibs, atualizado_em = now()
   WHERE id = c.id;

  -- Resolve uma divergência quando o banco já registrou o recebimento.
  SELECT * INTO t FROM public.erp_contas_receber WHERE id = c.titulo_id;
  IF t.status = 'recebido' THEN
    v_pago := round(t.valor_recebido * 100)::bigint;
    IF v_pago + p_cbs + p_ibs <> c.valor_liquido_centavos THEN
      RAISE EXCEPTION 'PORTAL: dinheiro recebido e valor separado não correspondem ao líquido da cobrança.';
    END IF;
    v_pagamento := 'erp-' || c.id::text;
    UPDATE public.erp_portal_cobrancas
       SET status = 'paga', pagamento_id = v_pagamento, pago_em = now(), erro = null, divergencia = null, atualizado_em = now()
     WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'pagamento.confirmado', 'pagamento_id', v_pagamento, 'valor_pago_centavos', v_pago,
      'modalidade', c.modalidade, 'referencia', c.referencia, 'contrato', 2, 'mes', c.dados->>'mes',
      'valor_bruto_centavos', c.valor_centavos,
      'retencoes_centavos', c.valor_centavos - c.valor_liquido_centavos,
      'split_payment_centavos', p_cbs + p_ibs
    ));
  END IF;
  INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
  VALUES (c.cliente_id, c.id, 'split.registrado', p_autor,
    jsonb_build_object('cbs', p_cbs, 'ibs', p_ibs, 'comprovante', p_comprovante, 'tipo', p_tipo));
  RETURN jsonb_build_object('ok', true);
END $$;

-- Acrescenta os dados da versão 2 aos eventos financeiros da fatura mensal.
CREATE OR REPLACE FUNCTION public.erp_portal_global_saida()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  e jsonb := NEW.corpo::jsonb;
  c public.erp_portal_cobrancas%ROWTYPE;
BEGIN
  IF e->>'referencia' IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM public.erp_portal_cobrancas
   WHERE cliente_id = NEW.cliente_id AND referencia = e->>'referencia' AND contrato = 2;
  IF NOT FOUND THEN RETURN NEW; END IF;
  e := e || jsonb_build_object('contrato', 2, 'mes', c.dados->>'mes');
  IF e->>'tipo' = 'cobranca.emitida' THEN
    e := e || jsonb_build_object(
      'valor_bruto_centavos', c.valor_centavos,
      'retencoes', c.dados->'fiscal'->'retencoes',
      'valor_liquido_centavos', c.valor_liquido_centavos
    );
  END IF;
  NEW.corpo := e::text;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_portal_global_saida ON public.erp_portal_saida;
CREATE TRIGGER erp_portal_global_saida BEFORE INSERT ON public.erp_portal_saida
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_global_saida();

CREATE OR REPLACE FUNCTION public.erp_portal_global_boleto()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c public.erp_portal_cobrancas%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE titulo_id = NEW.conta_receber_id AND contrato = 2;
  IF FOUND AND round(NEW.valor * 100)::bigint <> c.valor_liquido_centavos THEN
    RAISE EXCEPTION 'A cobrança bancária da Acesys deve ter o valor líquido das retenções.';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS erp_portal_global_boleto ON public.erp_boletos;
CREATE TRIGGER erp_portal_global_boleto BEFORE INSERT OR UPDATE OF valor ON public.erp_boletos
FOR EACH ROW EXECUTE FUNCTION public.erp_portal_global_boleto();

CREATE OR REPLACE FUNCTION public.erp_portal_titulo_alterado()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  c public.erp_portal_cobrancas%ROWTYPE;
  v_pago bigint;
  v_pagamento text;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE titulo_id = OLD.id FOR UPDATE;
  IF NOT FOUND THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Este título pertence ao portal de consultas e não pode ser excluído.';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Somente administradores e o perfil financeiro podem alterar cobranças do portal.';
  END IF;
  IF NEW.valor IS DISTINCT FROM OLD.valor OR NEW.cliente_id IS DISTINCT FROM OLD.cliente_id
     OR NEW.origem IS DISTINCT FROM OLD.origem THEN
    RAISE EXCEPTION 'Valor, cliente e origem da cobrança do portal não podem ser alterados.';
  END IF;

  IF NEW.status = 'recebido' AND OLD.status IS DISTINCT FROM 'recebido' THEN
    IF c.tipo = 'consumo_fiscal' THEN RETURN NEW; END IF;
    v_pago := round(NEW.valor_recebido * 100)::bigint;
    IF v_pago <> (CASE WHEN c.contrato = 2 THEN c.valor_liquido_centavos - c.split_cbs_centavos - c.split_ibs_centavos ELSE c.valor_centavos END)
       OR c.status IN ('cancelada', 'estornada') THEN
      UPDATE public.erp_portal_cobrancas
         SET divergencia = 'Pagamento recebido de ' || v_pago::text || ' centavos não corresponde à cobrança. O portal não foi creditado.',
             atualizado_em = now()
       WHERE id = c.id;
    ELSE
      v_pagamento := 'erp-' || c.id::text;
      UPDATE public.erp_portal_cobrancas
         SET status = 'paga', pagamento_id = v_pagamento, pago_em = now(), erro = null, atualizado_em = now()
       WHERE id = c.id;
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'pagamento.confirmado',
        'pagamento_id', v_pagamento,
        'valor_pago_centavos', v_pago,
        'modalidade', c.modalidade,
        'referencia', c.referencia
      ) || CASE WHEN c.contrato = 2 THEN jsonb_build_object(
        'contrato', 2, 'mes', c.dados->>'mes',
        'valor_bruto_centavos', c.valor_centavos,
        'retencoes_centavos', c.valor_centavos - c.valor_liquido_centavos,
        'split_payment_centavos', c.split_cbs_centavos + c.split_ibs_centavos
      ) ELSE '{}'::jsonb END);
    END IF;
    INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
    VALUES (c.cliente_id, c.id, 'pagamento.recebido', 'ERP', jsonb_build_object('valor_centavos', v_pago, 'meio', NEW.meio_recebimento));
  ELSIF NEW.status = 'cancelado' AND OLD.status IS DISTINCT FROM 'cancelado' THEN
    IF c.tipo = 'consumo_fiscal' AND current_setting('erp.portal_fiscal', true) = NEW.id::text THEN
      RETURN NEW;
    END IF;
    UPDATE public.erp_portal_cobrancas SET status = 'cancelada', atualizado_em = now() WHERE id = c.id;
    IF c.tipo <> 'consumo_fiscal' THEN
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'cobranca.cancelada', 'referencia', c.referencia,
        'motivo', coalesce(nullif(current_setting('erp.portal_motivo', true), ''), 'Cobrança cancelada no ERP')
      ));
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_transicao(
  p_id uuid, p_acao text, p_dados jsonb, p_autor text
) RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  c public.erp_portal_cobrancas%ROWTYPE;
  b public.erp_boletos%ROWTYPE;
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_despesa uuid;
BEGIN
  SELECT * INTO c FROM public.erp_portal_cobrancas WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PORTAL: cobrança não encontrada.'; END IF;

  IF p_acao = 'emitida' THEN
    IF c.status <> 'aguardando_aprovacao' THEN
      RAISE EXCEPTION 'PORTAL: a cobrança não está aguardando emissão.';
    END IF;
    UPDATE public.erp_portal_cobrancas SET status = 'emitida', erro = null, atualizado_em = now() WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'cobranca.emitida', 'referencia', c.referencia, 'erp_titulo_id', c.titulo_id::text,
      'meio', c.meio, 'vencimento', c.vencimento::text,
      'pix_emv', p_dados->'pix_emv', 'linha_digitavel', p_dados->'linha_digitavel', 'pdf_url', null
    ));

  ELSIF p_acao = 'baixa_manual' THEN
    IF c.tipo = 'consumo_fiscal' OR c.status NOT IN ('aguardando_aprovacao', 'emitida') THEN
      RAISE EXCEPTION 'PORTAL: esta cobrança não pode receber baixa manual.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_boletos WHERE conta_receber_id = c.titulo_id AND status IN ('aberto','atrasado','pago')) THEN
      RAISE EXCEPTION 'PORTAL: cancele a cobrança bancária antes de registrar pagamento manual.';
    END IF;
    IF c.contrato = 2 AND (coalesce((p_dados->>'split_cbs_centavos')::bigint, 0) > 0 OR coalesce((p_dados->>'split_ibs_centavos')::bigint, 0) > 0) THEN
      PERFORM public.erp_portal_global_split(c.id, coalesce((p_dados->>'split_cbs_centavos')::bigint, 0),
        coalesce((p_dados->>'split_ibs_centavos')::bigint, 0), p_dados->>'comprovante', p_autor,
        coalesce(p_dados->>'split_tipo', 'split_payment'));
      SELECT * INTO c FROM public.erp_portal_cobrancas WHERE id = p_id;
    END IF;
    UPDATE public.erp_contas_receber SET status = 'faturado' WHERE id = c.titulo_id AND status = 'previsto';
    PERFORM public.erp_baixa_manual(c.titulo_id, v_hoje,
        (CASE WHEN c.contrato = 2 THEN c.valor_liquido_centavos - c.split_cbs_centavos - c.split_ibs_centavos ELSE c.valor_centavos END) / 100.0, 'manual');

  ELSIF p_acao = 'cancelar' THEN
    IF c.status NOT IN ('aguardando_aprovacao', 'emitida') THEN
      RAISE EXCEPTION 'PORTAL: somente cobranças não pagas podem ser canceladas.';
    END IF;
    IF c.contrato = 2 AND c.nfse_status = 'emitindo' THEN
      RAISE EXCEPTION 'PORTAL: há uma emissão de NFS-e sem resultado confirmado.';
    END IF;
    IF EXISTS (SELECT 1 FROM public.erp_nfse WHERE conta_receber_id = c.titulo_id AND status = 'informada') THEN
      RAISE EXCEPTION 'PORTAL: cancele a NFS-e antes de cancelar a cobrança.';
    END IF;
    PERFORM set_config('erp.portal_motivo', p_dados->>'motivo', true);
    UPDATE public.erp_contas_receber SET status = 'cancelado' WHERE id = c.titulo_id;

  ELSIF p_acao = 'estornar' THEN
    IF c.status <> 'paga' THEN RAISE EXCEPTION 'PORTAL: somente pagamentos confirmados podem ser estornados.'; END IF;
    UPDATE public.erp_portal_cobrancas
       SET status = 'estornada',
           estorno_centavos = CASE WHEN c.contrato = 2 THEN c.valor_liquido_centavos - c.split_cbs_centavos - c.split_ibs_centavos ELSE c.valor_centavos END,
           atualizado_em = now()
     WHERE id = c.id;
    PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
      'tipo', 'pagamento.estornado',
      'estorno_id', 'estorno-' || c.id::text,
      'pagamento_id', c.pagamento_id,
      'referencia', c.referencia,
      'valor_centavos', CASE WHEN c.contrato = 2 THEN c.valor_liquido_centavos - c.split_cbs_centavos - c.split_ibs_centavos ELSE c.valor_centavos END,
      'motivo', p_dados->>'motivo'
    ));
    -- Registra a saída de dinheiro da devolução já realizada no banco.
    v_despesa := public.erp_criar_despesa(
      'operacional', 'Devolução ao cliente',
      'Estorno - ' || c.descricao || ' - ' || coalesce(p_dados->>'comprovante', ''),
      (SELECT name FROM public.clients WHERE id = c.cliente_id),
      (SELECT document FROM public.clients WHERE id = c.cliente_id),
      (CASE WHEN c.contrato = 2 THEN c.valor_liquido_centavos - c.split_cbs_centavos - c.split_ibs_centavos ELSE c.valor_centavos END) / 100.0, v_hoje,
      public.erp_portal_centro((SELECT centro_custo_id::text FROM public.erp_contas_receber WHERE id = c.titulo_id)),
      v_hoje
    );
    UPDATE public.erp_contas_pagar SET status = 'paga', data_pagamento = v_hoje WHERE despesa_id = v_despesa;

  ELSIF p_acao = 'nfse' THEN
    UPDATE public.erp_portal_cobrancas
       SET nfse_status = 'emitida', nfse_numero = p_dados->>'numero', erro = null, atualizado_em = now()
     WHERE id = c.id;
    IF c.nfse_status <> 'emitida' OR c.nfse_numero IS DISTINCT FROM p_dados->>'numero' THEN
      PERFORM public.erp_portal_enfileirar(c.cliente_id, jsonb_build_object(
        'tipo', 'nfse.emitida', 'referencia', c.referencia,
        'numero', p_dados->>'numero', 'valor_centavos', c.valor_centavos
      ));
    END IF;
    -- O título fiscal do consumo pré-pago não gera nova cobrança nem novo recebimento.
    IF c.tipo = 'consumo_fiscal' THEN
      PERFORM set_config('erp.portal_fiscal', c.titulo_id::text, true);
      UPDATE public.erp_contas_receber SET status = 'cancelado'
       WHERE id = c.titulo_id AND status IN ('previsto', 'faturado');
      PERFORM set_config('erp.portal_fiscal', '', true);
      UPDATE public.erp_portal_cobrancas SET status = 'paga', atualizado_em = now() WHERE id = c.id;
    END IF;
  ELSE
    RAISE EXCEPTION 'PORTAL: operação inválida.';
  END IF;

  INSERT INTO public.erp_portal_auditoria(cliente_id, cobranca_id, acao, autor, dados)
  VALUES (c.cliente_id, c.id, p_acao, p_autor, coalesce(p_dados, '{}'));
  RETURN (SELECT to_jsonb(x) FROM public.erp_portal_cobrancas x WHERE x.id = c.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.erp_portal_registrar_fornecedor(p_dados jsonb, p_autor text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
  v_fornecedor text := p_dados->>'fornecedor';
  v_mes text := p_dados->>'mes';
  v_valor bigint := (p_dados->>'valor_centavos')::bigint;
  v_despesa uuid;
  v_fatura uuid;
  v_total numeric;
  v_restante bigint;
  v_parte bigint;
  v_n integer;
  v_i integer := 0;
  r record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('erp_portal_fornecedor'));
  IF EXISTS (SELECT 1 FROM public.erp_portal_faturas_fornecedor WHERE fornecedor = v_fornecedor AND numero = p_dados->>'numero') THEN
    RAISE EXCEPTION 'PORTAL: esta fatura do fornecedor já foi registrada.';
  END IF;

  v_despesa := public.erp_criar_despesa(
    'operacional', 'Consultas cadastrais',
    'Fatura ' || (p_dados->>'numero') || ' - ' || v_fornecedor || ' - ' || v_mes,
    v_fornecedor, NULL, v_valor / 100.0, (v_mes || '-01')::date,
    (p_dados->>'centro_custo')::uuid, (p_dados->>'vencimento')::date
  );
  INSERT INTO public.erp_portal_faturas_fornecedor(fornecedor, numero, mes, valor_centavos, despesa_id)
  VALUES (v_fornecedor, p_dados->>'numero', v_mes, v_valor, v_despesa)
  RETURNING id INTO v_fatura;

  SELECT coalesce(sum((x->>'custo_centavos')::numeric), 0), count(DISTINCT s.cliente_id)
    INTO v_total, v_n
    FROM (
      SELECT cliente_id, mes, dados FROM public.erp_portal_resumos
      UNION ALL
      SELECT cliente_id, mes, calculo FROM public.erp_portal_global_meses
    ) s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
   WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
     AND (x->>'custo_centavos')::numeric > 0;

  IF v_total <= 0 THEN
    RAISE EXCEPTION 'PORTAL: não há custos deste fornecedor no resumo do mês para distribuir a fatura.';
  END IF;

  v_restante := v_valor;
  SELECT count(*) INTO v_n FROM (
    SELECT s.cliente_id
    FROM (
      SELECT cliente_id, mes, dados FROM public.erp_portal_resumos
      UNION ALL
      SELECT cliente_id, mes, calculo FROM public.erp_portal_global_meses
    ) s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
    WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
    GROUP BY s.cliente_id HAVING sum((x->>'custo_centavos')::numeric) > 0
  ) q;

  FOR r IN
    SELECT s.cliente_id, sum((x->>'custo_centavos')::numeric) AS custo
    FROM (
      SELECT cliente_id, mes, dados FROM public.erp_portal_resumos
      UNION ALL
      SELECT cliente_id, mes, calculo FROM public.erp_portal_global_meses
    ) s, jsonb_array_elements(coalesce(s.dados->'custos','[]')) x
    WHERE s.mes = v_mes AND x->>'fornecedor' = v_fornecedor
    GROUP BY s.cliente_id HAVING sum((x->>'custo_centavos')::numeric) > 0
    ORDER BY s.cliente_id
  LOOP
    v_i := v_i + 1;
    IF v_i = v_n THEN v_parte := v_restante;
    ELSE v_parte := floor(v_valor * r.custo / v_total)::bigint;
    END IF;
    v_restante := v_restante - v_parte;
    INSERT INTO public.erp_portal_rateios(fatura_id, cliente_id, valor_centavos)
    VALUES (v_fatura, r.cliente_id, v_parte);
  END LOOP;

  UPDATE public.erp_portal_faturas_fornecedor
     SET fiscal = coalesce(p_dados->'fiscal', '{}')
   WHERE id = v_fatura;
  INSERT INTO public.erp_portal_auditoria(acao, autor, dados)
  VALUES ('fornecedor.fatura', p_autor, p_dados);
  RETURN jsonb_build_object('id', v_fatura, 'despesa_id', v_despesa);
END;
$$;
DO $$
DECLARE t text; f record;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'erp_portal_global','erp_portal_global_arquivo','erp_portal_global_meses',
    'erp_portal_global_notas','erp_portal_global_comprovantes'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO service_role', t);
  END LOOP;
  GRANT DELETE ON public.erp_portal_global_comprovantes TO service_role;
  FOR f IN
    SELECT p.oid::regprocedure AS assinatura
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname LIKE 'erp_portal_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.assinatura);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.assinatura);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.erp_portal_salvar_precos(jsonb, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.erp_portal_receber(jsonb, text) FROM PUBLIC, anon, authenticated, service_role;

-- Transação individual substituída pela transação única deste arquivo.
-- Atualização do cache da API feita ao final deste arquivo.

DO $verificacao$
DECLARE faltando text;
BEGIN
  SELECT string_agg(t, ', ') INTO faltando
  FROM unnest(ARRAY[
    'erp_cliente_portal','erp_portal_cobrancas','erp_portal_recebidos','erp_portal_saida',
    'erp_portal_resumos','erp_portal_precos','erp_portal_auditoria','erp_portal_faturas_fornecedor',
    'erp_portal_rateios','erp_portal_global','erp_portal_global_arquivo','erp_portal_global_meses',
    'erp_portal_global_notas','erp_portal_global_comprovantes'
  ]) t
  WHERE to_regclass('public.' || t) IS NULL;
  IF faltando IS NOT NULL THEN
    RAISE EXCEPTION 'Instalação incompleta. Tabelas ausentes: %', faltando;
  END IF;
  IF position('erp.portal_fiscal' IN pg_get_functiondef('public.erp_titulo_guard()'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'Instalação incompleta: falta a proteção fiscal dos títulos.';
  END IF;
END
$verificacao$;

COMMIT;

NOTIFY pgrst, 'reload schema';

SELECT CASE
         WHEN to_regclass('public.erp_portal_global') IS NOT NULL
          AND to_regclass('public.erp_portal_cobrancas') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM pg_trigger
            WHERE tgrelid = to_regclass('public.erp_cliente_portal')
              AND tgname = 'erp_portal_global_somente_leitura'
          )
         THEN 'Estrutura do portal de consultas presente. Confirme que a execução terminou sem erros.'
         ELSE 'Estrutura do portal de consultas incompleta.'
       END AS resultado;
