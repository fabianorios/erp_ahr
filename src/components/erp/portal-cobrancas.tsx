import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatBrl } from "@/services/erp/domain";
import { lerValorPortal, type ProdutoPortal } from "@/services/erp/portal-consultas";
import { NOMES_RETENCOES, REGIMES, type CalculoFiscal, type CustoFornecedor, type LinhaCalculo } from "@/services/erp/portal-global";
import { ResumoFiscal } from "@/components/erp/portal-fiscal-resumo";
import type { FiscalNfse } from "@/services/erp/nfse-fiscal";

type Carteira = {
  saldo_pre_pago_centavos?: number;
  reservado_centavos?: number;
  pospago_usado_centavos?: number;
  divida_estorno_centavos?: number;
  bloqueado?: boolean;
};
type Cobranca = {
  id: string;
  referencia: string;
  tipo: "recarga" | "fechamento" | "consumo_fiscal";
  descricao: string;
  meio: "pix" | "boleto";
  valor_centavos: number;
  vencimento: string;
  status: "aguardando_aprovacao" | "emitida" | "paga" | "cancelada" | "estornada";
  erro: string | null;
  divergencia: string | null;
  nfse_status: "pendente" | "emitindo" | "emitida" | "erro" | "cancelada";
  nfse_numero: string | null;
  periodo: string | null;
  contrato?: number;
  valor_liquido_centavos?: number | null;
  split_cbs_centavos?: number;
  split_ibs_centavos?: number;
  liberada?: boolean;
  dados: { mensalidade_centavos?: number; fiscal?: CalculoFiscal; linhas?: LinhaCalculo[] };
  comprovantes?: { id: string; tipo: string; tributo: string; valor_centavos: number; comprovante: string }[];
  nota_fiscal?: { numero: string; dados: FiscalNfse } | null;
  boleto: { status: string; pix_emv: string | null; linha_digitavel: string | null } | null;
};
type Conciliacao = {
  mes: string;
  carteira: Carteira | null;
  consultas: { consulta_id: string; criado_em: string; modalidade: string; valor_centavos: number; estornada: boolean }[];
  divergencias: { referencia: string; mensagem: string }[];
  errosBanco: string[];
};
export type DadosCobranca = {
  cobrancas: Cobranca[];
  resumo: null | {
    quantidade: number;
    consumido_centavos: number;
    consumido_pre_pago_centavos?: number;
    estornado_centavos: number;
    custos: { fornecedor: string; quantidade: number; custo_centavos: number }[];
    carteira: Carteira;
    contrato?: number;
    fechado?: boolean;
    revisao?: number;
    calculo?: {
      vendas_centavos: number;
      participacao_acesys_centavos: number;
      linhas: LinhaCalculo[];
      linhas_originais: LinhaCalculo[];
      custos: CustoFornecedor[];
      fiscal: CalculoFiscal & { indisponivel?: string };
      saldo_anterior_centavos?: number;
      saldo_seguinte_centavos?: number;
    };
  };
  pendentes: { id: number; erro: string | null; tentativas: number }[];
  precos: { produto: ProdutoPortal; preco_centavos: number }[];
  auditoria: { id: number; acao: string; autor: string; criado_em: string }[];
  faturas: { id: string; fornecedor: string; numero: string; valor_centavos: number; cliente_centavos: number;
    fiscal?: { credito_centavos?: number; retencao_irrf_centavos?: number; retencao_csll_centavos?: number; valor_liquido_centavos?: number } }[];
  centros: { id: string; nome: string; ativo: boolean }[];
  emissaoHabilitada: boolean;
  conciliacao?: Conciliacao;
  atualizacaoPrecos?: { clientes_alterados: number; agendados: string[] };
};

const select = "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm";
const status: Record<Cobranca["status"], string> = {
  aguardando_aprovacao: "Aguardando emissão",
  emitida: "Aguardando pagamento",
  paga: "Paga",
  cancelada: "Cancelada",
  estornada: "Estornada",
};
const acoes: Record<string, string> = {
  "cobranca.criada": "Cobrança criada",
  "pagamento.recebido": "Pagamento recebido",
  emitida: "Cobrança emitida",
  baixa_manual: "Pagamento manual registrado",
  cancelar: "Cobrança cancelada",
  estornar: "Estorno registrado",
  nfse: "NFS-e emitida",
  "nfse.cancelada": "NFS-e cancelada",
  "nfse.liberada": "Emissão de NFS-e liberada",
  "consumo_fiscal.criado": "Registro fiscal de consumo criado",
  conciliacao: "Conciliação realizada",
  estornar_consulta: "Estorno de consulta solicitado",
  regularizar: "Dívida regularizada",
  "precos.padrao": "Tabela padrão alterada",
  "banco.cancelado": "Cobrança bancária cancelada",
  "global.configuracao": "Parâmetros globais alterados",
  "global.mes_liberado": "Mês liberado para novo fechamento",
  "split.registrado": "Split payment registrado",
  "fornecedor.fatura": "Fatura de fornecedor registrada",
};

function mesBrasil(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date()).slice(0, 7);
}
function hoje(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function dinheiro(v: number | string | null | undefined): string {
  return formatBrl(Math.round(Number(v ?? 0)));
}
function valorTexto(v: number | string): string {
  const n = Number(v);
  return `${Math.floor(n / 100)},${String(n % 100).padStart(2, "0")}`;
}
function data(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}
function dia(d: string): string {
  return String(d).slice(0, 10).split("-").reverse().join("/");
}

export async function requisitarCobrancas(clienteId: string, dados?: Record<string, unknown>, mes = mesBrasil()): Promise<DadosCobranca> {
  const sessao = await supabase?.auth.getSession();
  const token = sessao?.data.session?.access_token;
  if (!token) throw new Error("Entre de novo.");
  const endereco = clienteId === "global" ? "/api/portal-consultas/global/cobrancas" : `/api/clientes/${clienteId}/portal-cobrancas`;
  const resposta = await fetch(`${endereco}?mes=${encodeURIComponent(mes)}`, {
    method: dados === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(dados === undefined ? {} : { "content-type": "application/json" }) },
    body: dados === undefined ? undefined : JSON.stringify({ ...dados, mes }),
  });
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new Error(corpo.message ?? "Não foi possível acessar as cobranças do portal.");
  return corpo as DadosCobranca;
}

function Campo({ texto, children }: { texto: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-sm"><span className="font-medium">{texto}</span>{children}</label>;
}
function Secao({ titulo, children, recolhivel = false }: { titulo: string; children: ReactNode; recolhivel?: boolean }) {
  return (
    <Card>
      <CardContent className="min-w-0 px-4 py-4 sm:px-6">
        {recolhivel
          ? <details><summary className="cursor-pointer text-lg font-semibold">{titulo}</summary><div className="mt-4 grid min-w-0 gap-4">{children}</div></details>
          : <div className="grid min-w-0 gap-4"><h2 className="text-lg font-semibold">{titulo}</h2>{children}</div>}
      </CardContent>
    </Card>
  );
}

type Operacao = {
  acao: string;
  titulo: string;
  explicacao: string;
  cobranca?: Cobranca;
  consulta?: string;
};
const operacoes: Record<string, Omit<Operacao, "acao">> = {
  cancelar: { titulo: "Cancelar cobrança", explicacao: "A cobrança bancária também será cancelada." },
  cancelar_banco: { titulo: "Cancelar somente no banco", explicacao: "Use esta opção quando o cliente pagou por outro meio. Depois, registre o pagamento manual." },
  baixa_manual: { titulo: "Registrar pagamento manual", explicacao: "Registre somente um pagamento integral já recebido." },
  estornar: { titulo: "Registrar estorno integral", explicacao: "Faça a devolução no banco antes de registrar. O ERP retirará o crédito do portal e registrará a saída de dinheiro." },
  nfse: { titulo: "Emitir NFS-e", explicacao: "A nota será enviada ao Emissor Nacional. Se uma tentativa anterior falhou, confira antes se a nota já foi autorizada." },
  nfse_cancelar: { titulo: "Cancelar NFS-e", explicacao: "O cancelamento da nota também cancela a cobrança bancária ainda em aberto." },
  nfse_liberar: { titulo: "Liberar nova emissão de NFS-e", explicacao: "Confirme no Emissor Nacional que a nota não foi autorizada antes de liberar outra emissão." },
  nfse_consumo: { titulo: "Emitir NFS-e do consumo pré-pago", explicacao: "A nota corresponde ao consumo do mês selecionado e não gera nova cobrança ao cliente." },
  estornar_consulta: { titulo: "Estornar consulta", explicacao: "O valor da consulta será devolvido ao cliente no portal." },
  regularizar: { titulo: "Registrar pagamento de dívida", explicacao: "Registre um pagamento já recebido para quitar a dívida gerada por estorno." },
  split: { titulo: "Registrar split payment", explicacao: "Informe a CBS e o IBS separados na liquidação, conforme o comprovante." },
  comprovante_retencao: { titulo: "Registrar comprovante de retenção", explicacao: "Informe a referência do comprovante enviado pela Acesys." },
};

function liquido(c: Cobranca): number {
  return Number(c.contrato) === 2 && c.valor_liquido_centavos != null ? Number(c.valor_liquido_centavos) : Number(c.valor_centavos);
}
function esperado(c: Cobranca): number {
  return liquido(c) - (Number(c.contrato) === 2 ? Number(c.split_cbs_centavos ?? 0) + Number(c.split_ibs_centavos ?? 0) : 0);
}

export function PortalCobrancas({ clienteId }: { clienteId: string; onConfiguracaoAlterada?: () => Promise<void> }) {
  const global = clienteId === "global";
  const qc = useQueryClient();
  const [mes, setMes] = useState(mesBrasil);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [operacao, setOperacao] = useState<Operacao | null>(null);
  const [motivo, setMotivo] = useState("");
  const [comprovante, setComprovante] = useState("");
  const [valor, setValor] = useState("");
  const [codigo, setCodigo] = useState("1");
  const [cbs, setCbs] = useState("");
  const [ibs, setIbs] = useState("");
  const [tributo, setTributo] = useState("");
  const [tipoSplit, setTipoSplit] = useState("split_payment");
  const [conciliacao, setConciliacao] = useState<Conciliacao | null>(null);
  const [filtro, setFiltro] = useState("todas");
  const chave = ["erp", "portal-cobrancas", clienteId, mes];
  const consulta = useQuery({
    queryKey: chave,
    queryFn: () => requisitarCobrancas(clienteId, undefined, mes),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const d = consulta.data;

  async function executar(pedido: Record<string, unknown>, sucesso = "Operação concluída."): Promise<boolean> {
    setOcupado(true);
    setErro("");
    try {
      const novos = await requisitarCobrancas(clienteId, pedido, mes);
      qc.setQueryData(chave, novos);
      if (novos.conciliacao) setConciliacao(novos.conciliacao);
      if (novos.pendentes.length) toast.warning("Operação registrada no ERP. Há atualizações pendentes de envio ao portal.");
      else toast.success(sucesso);
      return true;
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível concluir.");
      void consulta.refetch();
      return false;
    } finally {
      setOcupado(false);
    }
  }

  function abrir(acao: string, cobranca?: Cobranca, consultaId?: string) {
    setOperacao({ acao, ...operacoes[acao], cobranca, consulta: consultaId });
    setMotivo("");
    setComprovante("");
    setCodigo("1");
    setValor(cobranca ? valorTexto(esperado(cobranca)) : "");
    setCbs("");
    setIbs("");
    setTipoSplit("split_payment");
    const ret = cobranca?.dados?.fiscal?.retencoes;
    setTributo(ret ? Object.keys(ret).find((k) => ret[k as keyof typeof ret] > 0) ?? "" : "");
    if (acao === "estornar" && cobranca && Number(cobranca.contrato) === 2) {
      setOperacao({ acao, ...operacoes[acao], explicacao: "Faça a devolução no banco antes de registrar. O ERP registrará a saída de dinheiro e avisará o portal.", cobranca });
    }
    setErro("");
  }

  async function confirmar() {
    if (!operacao) return;
    try {
      const pedido: Record<string, unknown> = { acao: operacao.acao, motivo, comprovante };
      if (operacao.cobranca) pedido.id = operacao.cobranca.id;
      if (operacao.consulta) pedido.consulta_id = operacao.consulta;
      if (operacao.acao === "baixa_manual" || operacao.acao === "regularizar") pedido.valor_centavos = lerValorPortal(valor, "Valor recebido");
      if (operacao.acao === "nfse_cancelar") pedido.codigo_motivo = codigo;
      if (operacao.acao === "split" || (operacao.acao === "baixa_manual" && Number(operacao.cobranca?.contrato) === 2)) {
        pedido.split_cbs_centavos = cbs.trim() ? lerValorPortal(cbs, "CBS separada") : 0;
        pedido.split_ibs_centavos = ibs.trim() ? lerValorPortal(ibs, "IBS separado") : 0;
        pedido.split_tipo = tipoSplit;
      }
      if (operacao.acao === "comprovante_retencao") pedido.tributo = tributo;
      if (await executar(pedido)) {
        setOperacao(null);
        if (operacao.acao === "estornar_consulta" || operacao.acao === "regularizar") setConciliacao(null);
      }
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Confira os dados.");
    }
  }

  if (consulta.isPending) return <p className="text-sm text-muted-foreground">Carregando cobranças…</p>;
  if (!d) return (
    <Secao titulo="Cobranças e consumo">
      <p role="alert" className="text-sm text-destructive">{consulta.error instanceof Error ? consulta.error.message : "Não foi possível carregar."}</p>
      <div><Button type="button" variant="outline" onClick={() => void consulta.refetch()}>Tentar novamente</Button></div>
    </Secao>
  );

  const carteira = conciliacao?.carteira ?? d.resumo?.carteira;
  const calculo = d.resumo?.calculo;
  const custos = calculo?.custos ?? d.resumo?.custos ?? [];
  const custoPorFornecedor = new Map<string, number>();
  for (const c of custos) custoPorFornecedor.set(c.fornecedor, (custoPorFornecedor.get(c.fornecedor) ?? 0) + Number(c.custo_centavos));
  for (const fornecedor of new Set(d.faturas.map((f) => f.fornecedor))) {
    custoPorFornecedor.set(fornecedor, d.faturas.filter((f) => f.fornecedor === fornecedor).reduce((s, f) => s + Number(f.cliente_centavos), 0));
  }
  const custoTotal = [...custoPorFornecedor.values()].reduce((s, v) => s + v, 0);
  const mensalidades = d.cobrancas.filter((c) => c.tipo === "fechamento" && c.periodo?.slice(0, 7) === mes && c.status !== "cancelada")
    .reduce((s, c) => s + Number(c.dados?.mensalidade_centavos ?? 0), 0);
  const receita = calculo ? Number(calculo.fiscal.valor_bruto_centavos)
    : Number(d.resumo?.consumido_centavos ?? 0) - Number(d.resumo?.estornado_centavos ?? 0) + mensalidades;
  const quantidade = calculo ? calculo.linhas_originais.filter((l) => l.produto !== "mensalidade").reduce((s, l) => s + l.quantidade, 0)
    : d.resumo?.quantidade ?? 0;
  const lista = d.cobrancas.filter((c) => filtro === "todas" || c.status === filtro);

  return (
    <div className="grid min-w-0 gap-4">
      <Secao titulo="Cobranças e consumo">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-48">
            <Campo texto="Mês">
              <Input type="month" value={mes} disabled={ocupado} onChange={(e) => {
                if (e.target.value) { setMes(e.target.value); setConciliacao(null); setOperacao(null); }
              }} />
            </Campo>
          </div>
          <Button type="button" variant="outline" disabled={ocupado} onClick={() => void consulta.refetch()}>Atualizar</Button>
          {global && <Button type="button" disabled={ocupado} onClick={() => void executar({ acao: "conciliar" }, "Conciliação concluída.")}>Conciliar com o portal</Button>}
        </div>
        {!d.emissaoHabilitada && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            A emissão de cobranças bancárias e NFS-e do portal está desativada no servidor. As solicitações continuam sendo registradas.
          </p>
        )}
        {d.pendentes.length > 0 && (
          <div role="status" className="grid gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p>{d.pendentes.length} atualização(ões) pendente(s) de envio ao portal.{d.pendentes[0].erro ? ` ${d.pendentes[0].erro}` : ""}</p>
            <div><Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => void executar({ acao: "reenviar" }, "Atualizações enviadas.")}>Reenviar atualizações</Button></div>
          </div>
        )}
        {carteira ? (
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Indicador nome="Saldo pré-pago" valor={dinheiro(carteira.saldo_pre_pago_centavos)} />
            <Indicador nome="Saldo reservado" valor={dinheiro(carteira.reservado_centavos)} />
            <Indicador nome="Crédito pós-pago utilizado" valor={dinheiro(carteira.pospago_usado_centavos)} />
            <Indicador nome="Dívida de estorno" valor={dinheiro(carteira.divida_estorno_centavos)} />
          </dl>
        ) : global ? <p className="text-sm text-muted-foreground">A Acesys cobra os clientes finais e envia ao ERP somente os totais mensais para faturamento.</p> : null}
        {carteira?.bloqueado && <p className="text-sm font-medium text-destructive">O cliente está bloqueado para novas consultas pagas.</p>}
        {Number(carteira?.divida_estorno_centavos ?? 0) > 0 && (
          <div><Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("regularizar")}>Registrar pagamento de dívida</Button></div>
        )}
      </Secao>

      {erro && <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-destructive">{erro}</p>}

      {operacao && (
        <div role="dialog" aria-modal="true" aria-label={operacao.titulo} className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-4">
          <form className="grid max-h-full w-full max-w-md gap-4 overflow-y-auto rounded-lg bg-background p-5 shadow-lg" onSubmit={(e) => { e.preventDefault(); void confirmar(); }}>
            <h3 className="text-lg font-semibold">{operacao.titulo}</h3>
            {operacao.cobranca && <p className="break-words text-sm font-medium">{operacao.cobranca.descricao} · {dinheiro(operacao.cobranca.valor_centavos)}</p>}
            <p className="text-sm text-muted-foreground">{operacao.explicacao}</p>
            {(operacao.acao === "baixa_manual" || operacao.acao === "regularizar") && (
              <Campo texto="Valor recebido (R$)"><Input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} required /></Campo>
            )}
            {operacao.cobranca && Number(operacao.cobranca.contrato) === 2 && (operacao.acao === "split" || (operacao.acao === "baixa_manual"
              && operacao.cobranca.dados.fiscal?.periodo?.cbs_efetivo
              && !["simples_iii", "simples_v"].includes(operacao.cobranca.dados.fiscal.periodo.regime_ahr ?? ""))) && (
              <>
                <EscolhaSplit valor={tipoSplit} mudar={setTipoSplit} />
                <Campo texto="CBS separada (R$)"><Input inputMode="decimal" value={cbs} onChange={(e) => setCbs(e.target.value)} placeholder="0,00" /></Campo>
                <Campo texto="IBS separado (R$)"><Input inputMode="decimal" value={ibs} onChange={(e) => setIbs(e.target.value)} placeholder="0,00" /></Campo>
              </>
            )}
            {operacao.acao === "comprovante_retencao" && operacao.cobranca && (
              <Campo texto="Tributo retido">
                <select className={select} value={tributo} onChange={(e) => setTributo(e.target.value)} required>
                  {(Object.keys(NOMES_RETENCOES) as (keyof typeof NOMES_RETENCOES)[])
                    .filter((k) => Number(operacao.cobranca?.dados.fiscal?.retencoes?.[k] ?? 0) > 0)
                    .map((k) => <option key={k} value={k}>{NOMES_RETENCOES[k]} — {dinheiro(operacao.cobranca?.dados.fiscal?.retencoes[k])}</option>)}
                </select>
              </Campo>
            )}
            {["baixa_manual", "estornar", "regularizar", "split", "comprovante_retencao"].includes(operacao.acao) && (
              <Campo texto="Referência do comprovante"><Input maxLength={200} value={comprovante} onChange={(e) => setComprovante(e.target.value)} required /></Campo>
            )}
            {operacao.acao === "nfse_cancelar" && (
              <Campo texto="Motivo fiscal">
                <select className={select} value={codigo} onChange={(e) => setCodigo(e.target.value)}>
                  <option value="1">Erro na emissão</option><option value="2">Serviço não prestado</option>
                </select>
              </Campo>
            )}
            {["cancelar", "estornar", "nfse_cancelar", "nfse_liberar", "estornar_consulta", "regularizar"].includes(operacao.acao) && (
              <Campo texto={operacao.acao === "nfse_cancelar" ? "Justificativa (mínimo de 15 caracteres)" : "Motivo"}>
                <Input maxLength={255} value={motivo} onChange={(e) => setMotivo(e.target.value)} required />
              </Campo>
            )}
            {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" disabled={ocupado} onClick={() => { setOperacao(null); setErro(""); }}>Voltar</Button>
              <Button type="submit" disabled={ocupado}>{ocupado ? "Aguarde…" : "Confirmar"}</Button>
            </div>
          </form>
        </div>
      )}

      <Secao titulo="Cobranças">
        <div className="sm:w-64">
          <Campo texto="Mostrar">
            <select className={select} value={filtro} onChange={(e) => setFiltro(e.target.value)}>
              <option value="todas">Todas</option>
              {Object.entries(status).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Campo>
        </div>
        {lista.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma cobrança encontrada.</p>}
        <ul className="grid gap-3">
          {lista.map((c) => {
            const aberta = c.status === "aguardando_aprovacao" || c.status === "emitida";
            const bancoAberto = Boolean(c.boleto && ["aberto", "atrasado"].includes(c.boleto.status));
            const somenteFiscal = c.tipo === "consumo_fiscal";
            return (
              <li key={c.id} className="grid min-w-0 gap-3 rounded-lg border p-3" data-cobranca={c.referencia}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="break-words font-medium">{c.descricao}</p>
                    <p className="text-sm text-muted-foreground">
                      {somenteFiscal ? "Registro fiscal, sem nova cobrança" : `${c.meio === "pix" ? "Pix" : "Boleto"} · vencimento ${dia(c.vencimento)}`}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-semibold">{dinheiro(liquido(c))}</p>
                    <p className="text-xs text-muted-foreground">{somenteFiscal ? (c.status === "paga" ? "Compensado pelo saldo pré-pago" : "Fiscal") : status[c.status]}</p>
                  </div>
                </div>
                {Number(c.contrato) === 2 && c.dados.fiscal && (
                  <>
                    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                      <div><dt className="text-muted-foreground">Valor bruto</dt><dd>{dinheiro(c.valor_centavos)}</dd></div>
                      <div><dt className="text-muted-foreground">Retenções</dt><dd>{dinheiro(Number(c.valor_centavos) - liquido(c))}</dd></div>
                      <div><dt className="text-muted-foreground">Líquido a cobrar</dt><dd className="font-medium">{dinheiro(liquido(c))}</dd></div>
                      <div><dt className="text-muted-foreground">Participação da Acesys</dt><dd>{dinheiro(c.dados.fiscal.participacao_acesys_centavos)}</dd></div>
                    </dl>
                    <details className="text-sm">
                      <summary className="cursor-pointer">Detalhes fiscais e comprovantes</summary>
                      <div className="mt-3 grid gap-3">
                        <ResumoFiscal c={c.dados.fiscal} />
                        {c.nota_fiscal && <p>NFS-e nº {c.nota_fiscal.numero}: {REGIMES[c.nota_fiscal.dados.regime]} · leiaute {c.nota_fiscal.dados.leiaute}</p>}
                        {(c.comprovantes ?? []).map((x) => (
                          <p key={x.id} className="break-words">
                            {x.tipo === "retencao" ? "Retenção" : x.tipo === "split_payment" ? "Split payment" : "Recolhimento direto"} de {x.tributo.toUpperCase()}: {dinheiro(x.valor_centavos)} · {x.comprovante}
                          </p>
                        ))}
                      </div>
                    </details>
                  </>
                )}
                {c.boleto && aberta && bancoAberto && (
                  <details className="text-sm">
                    <summary className="cursor-pointer">Dados para pagamento</summary>
                    {c.boleto.pix_emv && <p className="mt-2 break-all">Pix copia e cola: {c.boleto.pix_emv}</p>}
                    {c.boleto.linha_digitavel && <p className="mt-1 break-all">Linha digitável: {c.boleto.linha_digitavel}</p>}
                  </details>
                )}
                <p className="text-sm">
                  NFS-e: {c.nfse_status === "emitida" ? `nº ${c.nfse_numero}` : c.nfse_status === "cancelada" ? `nº ${c.nfse_numero} cancelada` : c.nfse_status === "erro" ? "erro na emissão" : c.nfse_status === "emitindo" ? "emissão sem confirmação" : "não emitida"}
                </p>
                {c.erro && <p className="break-words text-sm text-destructive">{c.erro}</p>}
                {c.divergencia && <p className="break-words text-sm font-medium text-destructive">{c.divergencia}</p>}
                <div className="flex flex-wrap gap-2">
                  {c.status === "aguardando_aprovacao" && !somenteFiscal && (
                    <Button type="button" size="sm" disabled={ocupado || !d.emissaoHabilitada} onClick={() => void executar({ acao: "emitir", id: c.id }, "Cobrança emitida.")}>Emitir cobrança</Button>
                  )}
                  {c.boleto && aberta && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado || !d.emissaoHabilitada} onClick={() => void executar({ acao: "verificar", id: c.id }, "Pagamento consultado na Cora.")}>Verificar pagamento</Button>
                  )}
                  {aberta && !somenteFiscal && !bancoAberto && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("baixa_manual", c)}>Pagamento manual</Button>
                  )}
                  {aberta && bancoAberto && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado || !d.emissaoHabilitada} onClick={() => abrir("cancelar_banco", c)}>Cancelar somente no banco</Button>
                  )}
                  {aberta && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("cancelar", c)}>Cancelar cobrança</Button>
                  )}
                  {c.status === "paga" && !somenteFiscal && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("estornar", c)}>Registrar estorno</Button>
                  )}
                  {c.status !== "cancelada" && c.status !== "estornada" && ["pendente", "erro", "cancelada"].includes(c.nfse_status) && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado || !d.emissaoHabilitada} onClick={() => abrir("nfse", c)}>Emitir NFS-e</Button>
                  )}
                  {c.nfse_status === "emitida" && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado || !d.emissaoHabilitada} onClick={() => abrir("nfse_cancelar", c)}>Cancelar NFS-e</Button>
                  )}
                  {c.nfse_status === "emitindo" && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("nfse_liberar", c)}>Conferir NFS-e</Button>
                  )}
                  {Number(c.contrato) === 2 && c.status !== "cancelada" && Number(c.dados.fiscal?.retencoes_centavos ?? 0) > 0 && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("comprovante_retencao", c)}>Comprovante de retenção</Button>
                  )}
                  {Number(c.contrato) === 2 && aberta && c.dados.fiscal?.periodo?.cbs_efetivo
                    && !["simples_iii", "simples_v"].includes(c.dados.fiscal.periodo.regime_ahr ?? "") && (
                    <Button type="button" size="sm" variant="outline" disabled={ocupado} onClick={() => abrir("split", c)}>Registrar split payment</Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </Secao>

      {conciliacao && (
        <Secao titulo="Resultado da conciliação">
          {conciliacao.divergencias.length === 0 && conciliacao.errosBanco.length === 0
            ? <p className="text-sm text-emerald-700">As cobranças do ERP e do portal estão de acordo neste mês.</p>
            : <ul className="grid gap-1 text-sm text-destructive">
                {conciliacao.divergencias.map((x, i) => <li key={i} className="break-words">{x.mensagem} <span className="text-xs">({x.referencia})</span></li>)}
                {conciliacao.errosBanco.map((x, i) => <li key={`b${i}`} className="break-words">{x}</li>)}
              </ul>}
        </Secao>
      )}

      <Secao titulo="Consumo, custos e margem">
        {!d.resumo && <p className="text-sm text-muted-foreground">Ainda não há resumo de consumo para este mês.</p>}
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Indicador nome="Consultas" valor={String(quantidade)} />
          <Indicador nome={calculo ? "Receita bruta da AHR" : "Receita do mês"} valor={dinheiro(receita)} />
          <Indicador nome="Custos dos fornecedores" valor={dinheiro(custoTotal)} />
          <Indicador nome="Margem" valor={dinheiro(receita - custoTotal)} />
        </dl>
        {calculo && (
          <>
            <p className="text-sm">{d.resumo?.fechado ? "Mês fechado" : "Resumo parcial"} · revisão {d.resumo?.revisao}</p>
            {calculo.linhas_originais.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead><tr className="border-b">
                    <th className="p-2">Serviço</th><th className="p-2 text-right">Consultas</th><th className="p-2 text-right">Franquia</th>
                    <th className="p-2 text-right">Estornos</th><th className="p-2 text-right">Acesys</th><th className="p-2 text-right">AHR</th>
                  </tr></thead>
                  <tbody>
                    {calculo.linhas_originais.map((l, i) => (
                      <tr key={i} className="border-b">
                        <td className="p-2">{l.nome}</td><td className="p-2 text-right">{l.quantidade}</td>
                        <td className="p-2 text-right">{l.franquia}</td><td className="p-2 text-right">{l.quantidade_estornada}</td>
                        <td className="whitespace-nowrap p-2 text-right">{dinheiro(l.participacao_acesys_centavos)}</td>
                        <td className="whitespace-nowrap p-2 text-right">{dinheiro(l.valor_ahr_centavos)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {Number(calculo.saldo_anterior_centavos ?? 0) > 0 && <p className="text-sm">Saldo credor anterior: {dinheiro(calculo.saldo_anterior_centavos)}</p>}
            {Number(calculo.saldo_seguinte_centavos ?? 0) > 0 && <p className="text-sm">Saldo credor para o próximo mês: {dinheiro(calculo.saldo_seguinte_centavos)}</p>}
            {calculo.fiscal.indisponivel
              ? <p className="text-sm text-amber-800">{calculo.fiscal.indisponivel}</p>
              : <details><summary className="cursor-pointer text-sm font-medium">Impostos e resultado estimado do mês</summary><div className="mt-3"><ResumoFiscal c={calculo.fiscal} /></div></details>}
          </>
        )}
        <p className="text-sm text-muted-foreground">
          A receita soma o consumo e a mensalidade do período, descontados os estornos de consultas. Os custos usam as faturas registradas ou, enquanto não houver fatura, a estimativa do portal.
          {!calculo && <> Estornos de consultas no mês: {dinheiro(d.resumo?.estornado_centavos)}.</>}
        </p>
        {custos.length > 0 && (
          <ul className="grid gap-1 text-sm">
            {custos.map((c, i) => <li key={i}>{c.fornecedor}: {c.quantidade} consulta(s), custo estimado {dinheiro(c.custo_centavos)}</li>)}
          </ul>
        )}
        {d.faturas.length > 0 && (
          <ul className="grid gap-1 text-sm">
            {d.faturas.map((f) => <li key={f.id} className="break-words">
                Fatura {f.numero} · {f.fornecedor}: {dinheiro(f.valor_centavos)} no total, {dinheiro(f.cliente_centavos)} {global ? "atribuído à Acesys" : "deste cliente"}
                {f.fiscal && f.fiscal.valor_liquido_centavos != null && (
                  <span className="block text-muted-foreground">
                    Crédito tributário {dinheiro(f.fiscal.credito_centavos)} · retenções estimadas {dinheiro(Number(f.fiscal.retencao_irrf_centavos ?? 0) + Number(f.fiscal.retencao_csll_centavos ?? 0))} · líquido estimado ao fornecedor {dinheiro(f.fiscal.valor_liquido_centavos)}
                  </span>
                )}
              </li>)}
          </ul>
        )}
        <Fornecedor key={mes} dados={d} ocupado={ocupado} executar={executar} />
      </Secao>

      <Secao titulo="Histórico financeiro" recolhivel>
        {d.auditoria.length === 0 && <p className="text-sm text-muted-foreground">Nenhum registro.</p>}
        <ol className="grid gap-2 text-sm">
          {d.auditoria.map((a) => (
            <li key={a.id} className="break-words border-b pb-2">
              <span className="font-medium">{acoes[a.acao] ?? a.acao}</span>
              <span className="block text-xs text-muted-foreground">{data(a.criado_em)} (Brasília) · {a.autor}</span>
            </li>
          ))}
        </ol>
      </Secao>
    </div>
  );
}

function Indicador({ nome, valor }: { nome: string; valor: string }) {
  return <div className="min-w-0 rounded-lg border p-3"><dt className="text-xs text-muted-foreground">{nome}</dt><dd className="break-words text-lg font-semibold">{valor}</dd></div>;
}

type Executar = (pedido: Record<string, unknown>, sucesso?: string) => Promise<boolean>;

function EscolhaSplit({ valor, mudar }: { valor: string; mudar: (v: string) => void }) {
  return (
    <Campo texto="Forma de recolhimento de CBS e IBS">
      <select className={select} value={valor} onChange={(e) => mudar(e.target.value)}>
        <option value="split_payment">Split payment</option>
        <option value="recolhimento_direto">Recolhimento direto pelo adquirente</option>
      </select>
    </Campo>
  );
}

function Fornecedor({ dados, ocupado, executar }: { dados: DadosCobranca; ocupado: boolean; executar: Executar }) {
  const fornecedores = [...new Set((dados.resumo?.calculo?.custos ?? dados.resumo?.custos ?? []).map((c) => c.fornecedor))];
  const [credito, setCredito] = useState("");
  const [fornecedor, setFornecedor] = useState("");
  const [numero, setNumero] = useState("");
  const [valor, setValor] = useState("");
  const [centro, setCentro] = useState("");
  const [vencimento, setVencimento] = useState(hoje);
  const [erro, setErro] = useState("");
  const escolhido = fornecedor || fornecedores[0] || "";
  const centroEscolhido = centro || dados.centros.find((c) => c.ativo && c.nome === "Administrativo")?.id || "";

  async function salvar() {
    setErro("");
    try {
      const ok = await executar({
        acao: "fornecedor", fornecedor: escolhido, numero,
        valor_centavos: lerValorPortal(valor, "Valor da fatura"),
        centro_custo: centroEscolhido, vencimento,
        ...(credito.trim() ? { credito_centavos: lerValorPortal(credito, "Crédito tributário") } : {}),
      }, "Fatura do fornecedor registrada e distribuída.");
      if (ok) { setNumero(""); setValor(""); setCredito(""); }
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Confira os dados.");
    }
  }
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">Registrar fatura de fornecedor</summary>
      <form className="mt-3 grid gap-3" onSubmit={(e) => { e.preventDefault(); void salvar(); }}>
        <p className="text-sm text-muted-foreground">Cria uma despesa e uma conta a pagar pelo valor da fatura, com a estimativa de créditos e retenções.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Campo texto="Fornecedor">
            <select className={select} value={escolhido} onChange={(e) => setFornecedor(e.target.value)} required>
              {fornecedores.length === 0 && <option value="">Nenhum custo neste mês</option>}
              {fornecedores.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
          </Campo>
          <Campo texto="Número da fatura"><Input maxLength={100} value={numero} onChange={(e) => setNumero(e.target.value)} required /></Campo>
          <Campo texto="Valor total da fatura (R$)"><Input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} required /></Campo>
          <Campo texto="Crédito tributário da nota (R$, opcional)"><Input inputMode="decimal" value={credito} onChange={(e) => setCredito(e.target.value)} placeholder="Calcular automaticamente" /></Campo>
          <Campo texto="Centro de custo da despesa">
            <select className={select} value={centroEscolhido} onChange={(e) => setCentro(e.target.value)} required>
              <option value="">Selecione</option>
              {dados.centros.filter((c) => c.ativo).map((c) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
          </Campo>
          <Campo texto="Vencimento da fatura"><Input type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} required /></Campo>
        </div>
        {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
        <div><Button type="submit" disabled={ocupado || !escolhido}>Registrar fatura</Button></div>
      </form>
    </details>
  );
}
