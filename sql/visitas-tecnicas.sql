-- Relatório de visita técnica e implantação.
-- Não emite NFS-e, não altera Cora e não mexe no banco do Gestão.
-- Cole este script no SQL Editor do projeto do ERP e execute uma vez.
-- Quem já rodou este arquivo precisa rodar também sql/visitas-tecnicas-codigo.sql.

CREATE TABLE IF NOT EXISTS public.erp_visitas_tecnicas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo_sequencial text NOT NULL,
  cliente_id uuid NOT NULL REFERENCES public.clients(id),
  projeto_sistema text NOT NULL DEFAULT 'Implantação ERP AHR',
  data_visita date NOT NULL,
  hora_chegada time,
  hora_saida time,
  duracao_calculada text NOT NULL DEFAULT '',
  consultor_nome text NOT NULL,
  participantes_cliente jsonb NOT NULL DEFAULT '[]'::jsonb,
  objetivo_agenda text NOT NULL DEFAULT '',
  deliberacoes_gerais text NOT NULL DEFAULT '',
  status_relatorio text NOT NULL DEFAULT 'rascunho' CHECK (status_relatorio IN ('rascunho', 'finalizado', 'enviado')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT erp_visitas_participantes_array CHECK (jsonb_typeof(participantes_cliente) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS erp_visitas_tecnicas_codigo_uidx
  ON public.erp_visitas_tecnicas (codigo_sequencial);

CREATE INDEX IF NOT EXISTS erp_visitas_tecnicas_cliente_idx
  ON public.erp_visitas_tecnicas (cliente_id, data_visita DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.erp_visitas_diagnostico (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visita_id uuid NOT NULL REFERENCES public.erp_visitas_tecnicas(id) ON DELETE CASCADE,
  modulo text NOT NULL CHECK (modulo IN (
    'Cadastros Base',
    'Compras / Entradas',
    'Estoque',
    'Controles Gerenciais de Estoque',
    'Vendas e Orçamentos',
    'Faturamento / Fiscal',
    'Financeiro (CP / CR)',
    'Outros'
  )),
  estagio_atual text NOT NULL CHECK (estagio_atual IN (
    'Concluído',
    'Em Revisão / Validação',
    'Levantamento de Requisitos',
    'Parcial (Bloqueado)',
    'Aguardando Liberação',
    'Não Iniciado'
  )),
  detalhamento_tecnico text NOT NULL DEFAULT '',
  ordem integer NOT NULL
);

CREATE INDEX IF NOT EXISTS erp_visitas_diagnostico_visita_idx
  ON public.erp_visitas_diagnostico (visita_id, ordem);

CREATE TABLE IF NOT EXISTS public.erp_visitas_pendencias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visita_id uuid NOT NULL REFERENCES public.erp_visitas_tecnicas(id) ON DELETE CASCADE,
  codigo_pendencia text NOT NULL,
  descricao_requisito text NOT NULL,
  impacto_operacional text NOT NULL,
  criticidade text NOT NULL CHECK (criticidade IN ('Impeditivo / Crítico', 'Alto', 'Médio', 'Baixo')),
  responsavel_tecnico text NOT NULL,
  status text NOT NULL CHECK (status IN ('Em andamento', 'Aguardando posição de entrega', 'Pendente cliente', 'Concluído')),
  previsao_entrega date
);

CREATE UNIQUE INDEX IF NOT EXISTS erp_visitas_pendencias_codigo_uidx
  ON public.erp_visitas_pendencias (visita_id, codigo_pendencia);

CREATE TABLE IF NOT EXISTS public.erp_visitas_plano_acao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visita_id uuid NOT NULL REFERENCES public.erp_visitas_tecnicas(id) ON DELETE CASCADE,
  acao_entrega text NOT NULL,
  responsavel text NOT NULL,
  status_prazo text NOT NULL,
  ordem integer NOT NULL
);

CREATE INDEX IF NOT EXISTS erp_visitas_plano_visita_idx
  ON public.erp_visitas_plano_acao (visita_id, ordem);

DROP TRIGGER IF EXISTS erp_visitas_tecnicas_updated ON public.erp_visitas_tecnicas;
CREATE TRIGGER erp_visitas_tecnicas_updated
BEFORE UPDATE ON public.erp_visitas_tecnicas
FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DO $$
DECLARE
  tabela text;
BEGIN
  FOREACH tabela IN ARRAY ARRAY[
    'erp_visitas_tecnicas',
    'erp_visitas_diagnostico',
    'erp_visitas_pendencias',
    'erp_visitas_plano_acao'
  ]
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated, service_role', tabela);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tabela);
    EXECUTE format('DROP POLICY IF EXISTS erp_staff_all ON public.%I', tabela);
    EXECUTE format(
      'CREATE POLICY erp_staff_all ON public.%I FOR ALL TO authenticated USING (
        public.has_role(auth.uid(), ''admin'')
        OR public.has_role(auth.uid(), ''consultor'')
        OR public.has_role(auth.uid(), ''editor'')
        OR public.has_role(auth.uid(), ''beta_tester'')
      ) WITH CHECK (
        public.has_role(auth.uid(), ''admin'')
        OR public.has_role(auth.uid(), ''consultor'')
        OR public.has_role(auth.uid(), ''editor'')
        OR public.has_role(auth.uid(), ''beta_tester'')
      )',
      tabela
    );
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
