-- Cobrança do portal de consultas. Execute depois de sql/portal-consultas.sql.
-- Cria títulos avulsos, sem depender de proposta ou contrato.

BEGIN;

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

COMMIT;
NOTIFY pgrst, 'reload schema';
