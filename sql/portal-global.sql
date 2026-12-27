-- Parâmetros globais do portal de consultas e faturamento mensal da Acesys.
-- Execute depois de sql/portal-consultas.sql e sql/portal-cobranca.sql.
-- Pode ser executado novamente. Não exclui configurações, cobranças ou títulos anteriores.

BEGIN;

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
COMMIT;

BEGIN;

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

COMMIT;
NOTIFY pgrst, 'reload schema';
