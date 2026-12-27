import { useQuery } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PortalCobrancas } from "@/components/erp/portal-cobrancas";
import { ResumoFiscal } from "@/components/erp/portal-fiscal-resumo";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { formatBrl } from "@/services/erp/domain";
import { PRODUTOS_PORTAL, type EventoPortal } from "@/services/erp/portal-consultas";
import {
  CREDITOS_FORNECEDOR, MENSAGEM_FORNECEDOR_PORTAL, PADRAO_FORNECEDOR_PORTAL, REGIMES, fornecedorPadrao, hojeGlobal, periodoFiscal, produtoPadrao,
  simularProduto, sugerirPreco, validarConfiguracaoGlobal,
  type CalculoFiscal, type ConfiguracaoGlobal, type FiscalProduto, type FornecedorGlobal,
  type PeriodoFiscal, type ProdutoGlobal, type Regime,
} from "@/services/erp/portal-global";

type Versao = {
  versao: number; configuracao: ConfiguracaoGlobal; alterado_por: string; criado_em: string;
  status: string; erro: string | null; enviado_em: string | null;
};
type Dados = {
  inicial: ConfiguracaoGlobal;
  historico: Versao[];
  vigente: number | null;
  clientes: { id: string; nome: string; documento: string | null; email: string | null; cliente: boolean; cidade: string | null; uf: string | null }[];
  centros: { id: string; nome: string; ativo: boolean }[];
  legado: { cliente_id: string; cliente: string; versao: number; criado_em: string; evento: EventoPortal }[];
  precos_anteriores: { produto: string; preco_centavos: number }[];
  meses: { mes: string; cliente_id: string; revisao: number; fechado: boolean; cobranca_id: string | null; atualizado_em: string }[];
};

const select = "flex h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";
const grade = "grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3";

export async function requisitarGlobal(dados?: unknown): Promise<Dados> {
  const sessao = await supabase?.auth.getSession();
  const token = sessao?.data.session?.access_token;
  if (!token) throw new Error("Entre de novo.");
  const r = await fetch("/api/portal-consultas/global", {
    method: dados === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(dados === undefined ? {} : { "content-type": "application/json" }) },
    body: dados === undefined ? undefined : JSON.stringify(dados),
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(corpo.message ?? "Não foi possível acessar os parâmetros globais.");
  return corpo as Dados;
}

function dataHora(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}
function brl(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (Number.isInteger(v)) return formatBrl(v);
  return `R$ ${(v / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}
function nomeProduto(p: string): string {
  return (PRODUTOS_PORTAL as Record<string, string>)[p] ?? p;
}

const Invalidos = createContext<Map<string, string> | null>(null);

function Campo({ texto, children, ajuda }: { texto: string; children: ReactNode; ajuda?: string }) {
  return (
    <label className="grid min-w-0 content-start gap-1.5 text-sm">
      <span className="font-medium">{texto}</span>
      {children}
      {ajuda && <span className="text-xs text-muted-foreground">{ajuda}</span>}
    </label>
  );
}
function Secao({ titulo, children, descricao }: { titulo: string; children: ReactNode; descricao?: string }) {
  return (
    <Card className="min-w-0">
      <CardContent className="grid min-w-0 gap-4 px-4 py-4 sm:px-6">
        <div>
          <h2 className="text-lg font-semibold">{titulo}</h2>
          {descricao && <p className="mt-1 text-sm text-muted-foreground">{descricao}</p>}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
function Texto({ texto, valor, mudar, nulo = false, tipo = "text", ajuda, desabilitado = false }: {
  texto: string; valor: string | null; mudar: (v: string | null) => void; nulo?: boolean;
  tipo?: string; ajuda?: string; desabilitado?: boolean;
}) {
  return (
    <Campo texto={texto} ajuda={ajuda}>
      <Input aria-label={texto} type={tipo} disabled={desabilitado} value={valor ?? ""}
        onChange={(e) => mudar(nulo && e.target.value === "" ? null : e.target.value)} />
    </Campo>
  );
}
function lerNumero(texto: string): number | null {
  const t = texto.trim().replace(/^R\$\s*/i, "");
  if (!t) return null;
  let n: string;
  if (t.includes(",")) {
    if (!/^\d{1,3}(\.\d{3})*,\d*$/.test(t) && !/^\d+,\d*$/.test(t)) return NaN;
    n = t.replace(/\./g, "").replace(",", ".");
  } else n = t;
  if (!/^\d+(\.\d*)?$/.test(n)) return NaN;
  return Number(n);
}
function Numero({ texto, valor, mudar, moeda = false, nulo = false, ajuda, placeholder }: {
  texto: string; valor: number | null; mudar: (v: number | null) => void;
  moeda?: boolean; nulo?: boolean; ajuda?: string; placeholder?: string;
}) {
  const id = useId();
  const invalidos = useContext(Invalidos);
  const mostrar = (v: number | null) => {
    if (v == null || !Number.isFinite(v)) return "";
    if (!moeda) return String(v).replace(".", ",");
    return Number.isInteger(v) ? (v / 100).toFixed(2).replace(".", ",") : String(Number((v / 100).toFixed(6))).replace(".", ",");
  };
  const converter = (t: string): number | null => {
    const n = lerNumero(t);
    if (n === null || !Number.isFinite(n)) return n;
    return moeda ? Number((n * 100).toFixed(4)) : n;
  };
  const [local, setLocal] = useState(() => mostrar(valor));
  const [erro, setErro] = useState(false);
  useEffect(() => {
    const atual = converter(local);
    if (atual !== valor && !(erro && valor === null)) {
      setLocal(mostrar(valor));
      setErro(false);
      invalidos?.delete(id);
    }
    // Sincroniza somente quando o valor externo muda.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valor]);
  useEffect(() => () => { invalidos?.delete(id); }, [id, invalidos]);
  return (
    <Campo texto={texto} ajuda={ajuda}>
      <Input aria-label={texto} aria-invalid={erro || undefined} inputMode="decimal" value={local} placeholder={placeholder}
        onChange={(e) => {
          const t = e.target.value;
          setLocal(t);
          const n = converter(t);
          const invalido = (n !== null && !Number.isFinite(n)) || (n === null && !nulo);
          setErro(invalido);
          if (invalido) invalidos?.set(id, texto); else invalidos?.delete(id);
          mudar(n === null || !Number.isFinite(n) ? null : n);
        }} />
      {erro && <span className="text-xs text-destructive">Informe um número válido.</span>}
    </Campo>
  );
}
function Escolha({ texto, valor, mudar, opcoes, ajuda }: {
  texto: string; valor: string | null; mudar: (v: string) => void;
  opcoes: [string, string][] | Record<string, string>; ajuda?: string;
}) {
  const lista = Array.isArray(opcoes) ? opcoes : Object.entries(opcoes);
  return (
    <Campo texto={texto} ajuda={ajuda}>
      <select aria-label={texto} className={select} value={valor ?? ""} onChange={(e) => mudar(e.target.value)}>
        {lista.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </Campo>
  );
}
function Marcar({ texto, valor, mudar }: { texto: string; valor: boolean; mudar: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={valor} onChange={(e) => mudar(e.target.checked)} />
      <span>{texto}</span>
    </label>
  );
}

type Aba = "servicos" | "impostos" | "fornecedores" | "pagador" | "simulacao" | "faturamento" | "historico";
const abas: [Aba, string][] = [
  ["servicos", "Serviços e preços"],
  ["impostos", "Impostos e NFS-e"],
  ["fornecedores", "Fornecedores"],
  ["pagador", "Acesys e faturamento"],
  ["simulacao", "Simulação"],
  ["faturamento", "Cobranças mensais"],
  ["historico", "Histórico"],
];

export function PortalGlobalPage() {
  const { portalConsultas } = useAuth();
  const [revisao, setRevisao] = useState(0);
  const consulta = useQuery({
    queryKey: ["erp", "portal-global"],
    queryFn: () => requisitarGlobal(),
    enabled: Boolean(portalConsultas),
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  if (!portalConsultas) return <p role="alert" className="p-4 text-sm">Somente administradores e o perfil financeiro podem configurar o portal de consultas.</p>;
  return (
    <div className="grid min-w-0 gap-4 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold">Parâmetros globais do portal de consultas</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Os serviços, preços e impostos valem para todos os clientes finais. A AHR fatura mensalmente a Acesys, que cobra os clientes finais.
        </p>
      </div>
      {consulta.isPending ? <p className="text-sm text-muted-foreground">Carregando parâmetros…</p>
        : !consulta.data ? (
          <Secao titulo="Não foi possível carregar">
            <p role="alert" className="text-sm text-destructive">{consulta.error instanceof Error ? consulta.error.message : "Erro ao carregar."}</p>
            <div><Button type="button" variant="outline" onClick={() => void consulta.refetch()}>Tentar novamente</Button></div>
          </Secao>
        ) : <Editor key={revisao} inicial={consulta.data} recarregar={async () => { await consulta.refetch(); setRevisao((r) => r + 1); }} />}
    </div>
  );
}

function baseDe(d: Dados): ConfiguracaoGlobal {
  const v = d.historico.find((h) => h.versao === d.vigente) ?? d.historico[0];
  return structuredClone(v?.configuracao ?? d.inicial);
}

function Editor({ inicial, recarregar }: { inicial: Dados; recarregar: () => Promise<void> }) {
  const [params, setParams] = useSearchParams();
  const aba = (abas.some(([a]) => a === params.get("aba")) ? params.get("aba") : "servicos") as Aba;
  const [d, setD] = useState(inicial);
  const [c, setC] = useState<ConfiguracaoGlobal>(() => ({ ...baseDe(inicial), vigente_desde: null }));
  const [alterado, setAlterado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [invalidos] = useState(() => new Map<string, string>());
  const [formulario, setFormulario] = useState(0);
  const [agendado, setAgendado] = useState(false);
  const [agenda, setAgenda] = useState("");
  const [novo, setNovo] = useState({ produto: "", nome: "" });
  const [novoFornecedor, setNovoFornecedor] = useState({ id: "", nome: "" });
  const [periodo, setPeriodo] = useState(() => {
    const ps = baseDe(inicial).periodos_fiscais;
    const hoje = hojeGlobal();
    let i = 0;
    ps.forEach((p, j) => { if (p.inicio <= hoje && p.inicio >= ps[i].inicio) i = j; });
    return i;
  });
  const [novaVigencia, setNovaVigencia] = useState("");
  const [motivo, setMotivo] = useState("");
  const [liberar, setLiberar] = useState<string | null>(null);

  useEffect(() => {
    if (!alterado) return;
    const aviso = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [alterado]);

  function mudar(fn: (x: ConfiguracaoGlobal) => void) {
    setC((atual) => {
      const x = structuredClone(atual);
      fn(x);
      return x;
    });
    setAlterado(true);
    setErro("");
  }
  const produto = (i: number, p: Partial<ProdutoGlobal>) => mudar((x) => { Object.assign(x.produtos[i], p); });
  const fiscalProduto = (i: number, p: Partial<FiscalProduto>) => mudar((x) => { Object.assign(x.produtos[i].fiscal, p); });
  const fornecedor = (i: number, p: Partial<FornecedorGlobal>) => mudar((x) => { Object.assign(x.fornecedores[i], p); });
  const fiscal = (p: Partial<PeriodoFiscal>) => mudar((x) => {
    Object.assign(x.periodos_fiscais[periodo], p);
    if (!("confirmado" in p)) x.periodos_fiscais[periodo].confirmado = false;
  });

  function reiniciar(dados: Dados, config = baseDe(dados)) {
    setD(dados);
    setC({ ...structuredClone(config), vigente_desde: null });
    setAlterado(false);
    setAgendado(false);
    setAgenda("");
    invalidos.clear();
    setFormulario((f) => f + 1);
  }

  async function salvar() {
    setErro("");
    try {
      if (invalidos.size) throw new Error(`Corrija o campo: ${[...invalidos.values()][0]}.`);
      let vigente: string | null = null;
      if (agendado) {
        if (!agenda) throw new Error("Informe a data e a hora de início da vigência.");
        vigente = new Date(`${agenda}:00-03:00`).toISOString();
      }
      const config = validarConfiguracaoGlobal({ ...c, vigente_desde: vigente });
      setOcupado(true);
      const novos = await requisitarGlobal({
        acao: "salvar", versao: d.historico[0]?.versao ?? 0,
        configuracao: { ...config, vigente_desde: vigente },
      });
      reiniciar(novos, agendado ? novos.historico[0].configuracao : undefined);
      setPeriodo((p) => Math.min(p, novos.historico[0].configuracao.periodos_fiscais.length - 1));
      const ultimo = novos.historico[0];
      if (ultimo.status === "pendente") toast.warning("Parâmetros salvos no ERP. O envio ao portal está pendente.");
      else if (ultimo.status === "local") toast.success("Parâmetros salvos no ERP. Escolha a Acesys para enviá-los ao portal.");
      else toast.success(agendado ? "Parâmetros agendados e enviados ao portal." : "Parâmetros salvos e enviados ao portal.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar.");
    } finally {
      setOcupado(false);
    }
  }

  async function acao(dados: Record<string, unknown>, sucesso: string) {
    setOcupado(true);
    setErro("");
    try {
      const novos = await requisitarGlobal(dados);
      setD(novos);
      setLiberar(null);
      toast.success(sucesso);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível concluir.");
    } finally {
      setOcupado(false);
    }
  }

  const vigente = d.historico.find((h) => h.versao === d.vigente);
  const pendentes = d.historico.filter((h) => h.status === "pendente");
  const agendadas = d.historico.filter((h) => h.configuracao.vigente_desde && Date.parse(h.configuracao.vigente_desde) > Date.now());
  const pagador = d.clientes.find((x) => x.id === c.pagador.erp_cliente_id);
  const opcoesFornecedor: [string, string][] = [["", "Selecione"], ...c.fornecedores.map((f): [string, string] => [f.id, f.nome])];
  const regimes: [string, string][] = [["", "A definir"], ...Object.entries(REGIMES)];
  const p = c.periodos_fiscais[periodo] ?? c.periodos_fiscais[0];
  const n = (v: number | null) => v as number;

  return (
    <Invalidos.Provider value={invalidos}>
      <div className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3 text-sm">
          <div className="min-w-0">
            {vigente
              ? <p><strong>Versão {vigente.versao}</strong> vigente desde {dataHora(vigente.configuracao.vigente_desde)} (Brasília) · Portal {vigente.configuracao.ativo ? "ativo" : "inativo"} · {situacao(vigente)}</p>
              : <p>Nenhum parâmetro global foi salvo. O portal começa inativo e sem preços definidos.</p>}
            {agendadas.length > 0 && <p className="text-muted-foreground">Há {agendadas.length} versão(ões) agendada(s). Consulte o histórico.</p>}
            {pendentes.length > 0 && <p className="text-amber-800">{pendentes.length} versão(ões) pendente(s) de envio. {pendentes[0].erro}</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            {pendentes.length > 0 && <Button type="button" variant="outline" size="sm" disabled={ocupado} onClick={() => void acao({ acao: "reenviar" }, "Tentativa de envio concluída.")}>Reenviar ao portal</Button>}
            <Button type="button" variant="outline" size="sm" disabled={ocupado} onClick={() => {
              if (!alterado || window.confirm("Descartar as alterações não salvas e recarregar?")) void recarregar();
            }}>Recarregar</Button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Parâmetros globais">
          {abas.map(([a, nome]) => (
            <Button key={a} type="button" role="tab" aria-selected={aba === a} variant={aba === a ? "default" : "outline"}
              onClick={() => {
                setParams(a === "servicos" ? {} : { aba: a }, { replace: true });
                if (a === "faturamento" || a === "historico") {
                  void requisitarGlobal().then((novos) => {
                    setD((atual) => ({ ...atual, meses: novos.meses }));
                  }).catch(() => {});
                }
              }}>{nome}</Button>
          ))}
        </div>

        <fieldset key={formulario} disabled={ocupado} className="grid min-w-0 gap-4 border-0 p-0">
          <div hidden={aba !== "servicos"} className="grid min-w-0 gap-4">
            <Secao titulo="Serviços de consulta" descricao="O preço final é o valor cobrado do cliente final, com tributos. A Acesys retém sua participação, e a AHR fatura o restante à Acesys. Os preços podem ser alterados a qualquer momento.">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <Escolha texto="Portal de consultas" valor={c.ativo ? "sim" : "nao"} mudar={(v) => mudar((x) => { x.ativo = v === "sim"; })}
                  opcoes={[["nao", "Inativo"], ["sim", "Ativo"]]} />
                <AplicarParticipacao aplicar={(v) => mudar((x) => { x.produtos.forEach((s) => { s.participacao_acesys_percentual = v; }); })} />
              </div>
            </Secao>
            {c.produtos.map((s, i) => (
              <section key={i} aria-label={`Serviço ${s.nome}`} className="grid min-w-0 gap-3 rounded-lg border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="break-words font-semibold">{s.nome}</h3>
                    <p className="text-xs text-muted-foreground">{s.produto}</p>
                  </div>
                  <Marcar texto={`${s.nome} ativo`} valor={s.ativo} mudar={(v) => produto(i, { ativo: v })} />
                </div>
                <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <Escolha texto="Fornecedor" valor={s.fornecedor} opcoes={opcoesFornecedor} mudar={(v) => produto(i, { fornecedor: v || null })} />
                  <Numero texto="Custo (R$)" moeda nulo valor={s.custo_centavos} mudar={(v) => produto(i, { custo_centavos: v })} />
                  <Numero texto="Preço final (R$)" moeda nulo valor={s.preco_centavos} mudar={(v) => produto(i, { preco_centavos: v })} />
                  <Participacao valor={s.participacao_acesys_percentual} mudar={(v) => produto(i, { participacao_acesys_percentual: n(v) })} />
                  <div className="grid content-start gap-1 text-sm">
                    <span className="font-medium">Divisão por consulta</span>
                    <span>Acesys: {s.preco_centavos == null ? "—" : brl(s.preco_centavos * s.participacao_acesys_percentual / 100)}</span>
                    <span>AHR: {s.preco_centavos == null ? "—" : brl(s.preco_centavos * (1 - s.participacao_acesys_percentual / 100))}</span>
                  </div>
                </div>
                <details>
                  <summary className="cursor-pointer text-sm font-medium">Impostos, fornecedor alternativo e limites</summary>
                  <div className="mt-3 grid gap-4">
                    <div className={grade}>
                      <Texto texto="Nome do serviço" valor={s.nome} mudar={(v) => produto(i, { nome: v ?? "" })} />
                      <Escolha texto="Fornecedor alternativo" valor={s.fornecedor_alternativo} opcoes={[["", "Nenhum"], ...c.fornecedores.map((f): [string, string] => [f.id, f.nome])]}
                        mudar={(v) => produto(i, { fornecedor_alternativo: v || null, custo_alternativo_centavos: v ? s.custo_alternativo_centavos : null })} />
                      {s.fornecedor_alternativo && <Numero texto="Custo do fornecedor alternativo (R$)" moeda nulo valor={s.custo_alternativo_centavos} mudar={(v) => produto(i, { custo_alternativo_centavos: v })} />}
                      <Numero texto="Franquia mensal (consultas)" valor={s.franquia_mensal} mudar={(v) => produto(i, { franquia_mensal: n(v) })} />
                      <Numero texto="Limite mensal do serviço (R$)" moeda nulo valor={s.limite_mensal_centavos} mudar={(v) => produto(i, { limite_mensal_centavos: v })} placeholder="Sem limite" />
                    </div>
                    <h4 className="text-sm font-semibold">Regras fiscais do serviço</h4>
                    <div className={grade}>
                      <Escolha texto="Classificação da consulta" valor={s.fiscal.classificacao} opcoes={[["credito", "Consulta de crédito"], ["cadastral", "Consulta cadastral"]]}
                        mudar={(v) => fiscalProduto(i, { classificacao: v as FiscalProduto["classificacao"] })} />
                      <Texto texto="Código de tributação nacional" valor={s.fiscal.codigo_tributacao_nacional} mudar={(v) => fiscalProduto(i, { codigo_tributacao_nacional: v ?? "" })} />
                      <Texto texto="Código de tributação municipal" nulo valor={s.fiscal.codigo_tributacao_municipal} mudar={(v) => fiscalProduto(i, { codigo_tributacao_municipal: v })} ajuda="Vazio: usa o código configurado no servidor." />
                      <Texto texto="Código NBS" nulo valor={s.fiscal.codigo_nbs} mudar={(v) => fiscalProduto(i, { codigo_nbs: v })} ajuda="Vazio: usa o código configurado no servidor." />
                      <Texto texto="Indicador da operação (CBS/IBS)" valor={s.fiscal.indicador_operacao} mudar={(v) => fiscalProduto(i, { indicador_operacao: v ?? "" })} />
                      <Texto texto="CST de CBS/IBS" valor={s.fiscal.cst} mudar={(v) => fiscalProduto(i, { cst: v ?? "" })} />
                      <Texto texto="Classificação tributária (cClassTrib)" valor={s.fiscal.classificacao_tributaria} mudar={(v) => fiscalProduto(i, { classificacao_tributaria: v ?? "" })} />
                      <Numero texto="ISS do serviço (%)" nulo valor={s.fiscal.iss_percentual} mudar={(v) => fiscalProduto(i, { iss_percentual: v })} placeholder="Padrão" />
                      <Numero texto="Redução de CBS e IBS (%)" valor={s.fiscal.reducao_cbs_ibs_percentual} mudar={(v) => fiscalProduto(i, { reducao_cbs_ibs_percentual: n(v) })} />
                      <Numero texto="Retenção de IRRF do serviço (%)" nulo valor={s.fiscal.retencao_irrf_percentual} mudar={(v) => fiscalProduto(i, { retencao_irrf_percentual: v })} placeholder="Padrão" />
                      <Numero texto="Retenção de CSLL do serviço (%)" nulo valor={s.fiscal.retencao_csll_percentual} mudar={(v) => fiscalProduto(i, { retencao_csll_percentual: v })} placeholder="Padrão" />
                      <Numero texto="Retenção de INSS (%)" valor={s.fiscal.retencao_inss_percentual} mudar={(v) => fiscalProduto(i, { retencao_inss_percentual: n(v) })} />
                      <Escolha texto="Retenção de ISS" valor={s.fiscal.retencao_iss} opcoes={[["padrao", "Conforme o município"], ["sim", "Reter"], ["nao", "Não reter"]]}
                        mudar={(v) => fiscalProduto(i, { retencao_iss: v as FiscalProduto["retencao_iss"] })} />
                      <div className="flex items-center"><Marcar texto="Reter PIS e Cofins quando aplicável" valor={s.fiscal.reter_pis_cofins} mudar={(v) => fiscalProduto(i, { reter_pis_cofins: v })} /></div>
                    </div>
                    <div><Button type="button" size="sm" variant="outline" onClick={() => mudar((x) => {
                      const f = structuredClone(x.produtos[i].fiscal);
                      x.produtos.forEach((outro) => { outro.fiscal = { ...structuredClone(f), classificacao: outro.fiscal.classificacao }; });
                    })}>Copiar regras fiscais para todos os serviços</Button></div>
                  </div>
                </details>
              </section>
            ))}
            <Secao titulo="Adicionar serviço">
              <div className={grade}>
                <Texto texto="Código do novo serviço" valor={novo.produto} mudar={(v) => setNovo({ ...novo, produto: v ?? "" })} ajuda="Letras minúsculas, números e sublinhado. Exemplo: consulta_veicular." />
                <Texto texto="Nome do novo serviço" valor={novo.nome} mudar={(v) => setNovo({ ...novo, nome: v ?? "" })} />
              </div>
              <div><Button type="button" variant="outline" onClick={() => {
                const codigo = novo.produto.trim();
                if (!/^[a-z][a-z0-9_]{0,49}$/.test(codigo) || codigo === "mensalidade" || !novo.nome.trim()) { setErro("Informe um código válido e o nome do novo serviço."); return; }
                if (c.produtos.some((s) => s.produto === codigo)) { setErro("Já existe um serviço com esse código."); return; }
                setErro("");
                mudar((x) => { x.produtos.push(produtoPadrao(codigo, novo.nome.trim())); });
                setNovo({ produto: "", nome: "" });
              }}>Adicionar serviço</Button></div>
            </Secao>
          </div>

          <div hidden={aba !== "impostos"} className="grid min-w-0 gap-4">
            <Secao titulo="Vigências fiscais" descricao="Cada fechamento usa a vigência do último dia do mês de consumo. Confirme as alíquotas com a contabilidade.">
              <div className={grade}>
                <Escolha texto="Vigência fiscal" valor={String(periodo)} mudar={(v) => setPeriodo(Number(v))}
                  opcoes={c.periodos_fiscais.map((x, i): [string, string] => [String(i), `${x.nome} — ${x.inicio.split("-").reverse().join("/")}${x.confirmado ? "" : " (não confirmada)"}`])} />
                <Texto texto="Início de uma nova vigência" tipo="date" valor={novaVigencia} mudar={(v) => setNovaVigencia(v ?? "")} />
                <div className="flex items-end">
                  <Button type="button" variant="outline" disabled={!novaVigencia} onClick={() => {
                    if (c.periodos_fiscais.some((x) => x.inicio === novaVigencia)) { setErro("Já existe uma vigência fiscal nessa data."); return; }
                    const indice = c.periodos_fiscais.length;
                    mudar((x) => { x.periodos_fiscais.push({ ...structuredClone(p), inicio: novaVigencia, nome: `A partir de ${novaVigencia.split("-").reverse().join("/")}`, confirmado: false }); });
                    setPeriodo(indice);
                    setNovaVigencia("");
                    setErro("");
                  }}>Criar vigência a partir da selecionada</Button>
                </div>
              </div>
            </Secao>
            {p && <div key={periodo} className="grid min-w-0 gap-4">
              <Secao titulo="Regime tributário">
                <div className={grade}>
                  <Texto texto="Nome da vigência" valor={p.nome} mudar={(v) => fiscal({ nome: v ?? "" })} />
                  <Texto texto="Início da vigência" tipo="date" valor={p.inicio} mudar={(v) => fiscal({ inicio: v ?? "" })} />
                  <Escolha texto="Regime tributário da AHR" valor={p.regime_ahr} opcoes={regimes} mudar={(v) => fiscal({ regime_ahr: (v || null) as Regime | null })} />
                  <Escolha texto="Regime tributário da Acesys" valor={p.regime_acesys} opcoes={regimes} mudar={(v) => fiscal({ regime_acesys: (v || null) as Regime | null })} />
                  <Escolha texto="Tipo do pagador" valor={p.tipo_pessoa} opcoes={[["pj_privada", "Pessoa jurídica privada"], ["orgao_publico", "Órgão público"], ["pessoa_fisica", "Pessoa física"]]}
                    mudar={(v) => fiscal({ tipo_pessoa: v as PeriodoFiscal["tipo_pessoa"] })} />
                </div>
              </Secao>
              <Secao titulo="Tributos sobre o consumo">
                <Marcar texto="CBS e IBS são cobrados efetivamente nesta vigência" valor={p.cbs_efetivo} mudar={(v) => fiscal({ cbs_efetivo: v })} />
                <div className={grade}>
                  <Numero texto="CBS (%)" valor={p.cbs_percentual} mudar={(v) => fiscal({ cbs_percentual: n(v) })} />
                  <Numero texto="IBS (%)" valor={p.ibs_percentual} mudar={(v) => fiscal({ ibs_percentual: n(v) })} />
                  <Numero texto="ISS padrão (%)" valor={p.iss_percentual} mudar={(v) => fiscal({ iss_percentual: n(v) })} />
                  <Numero texto="PIS — Lucro Presumido (%)" valor={p.pis_presumido_percentual} mudar={(v) => fiscal({ pis_presumido_percentual: n(v) })} />
                  <Numero texto="Cofins — Lucro Presumido (%)" valor={p.cofins_presumido_percentual} mudar={(v) => fiscal({ cofins_presumido_percentual: n(v) })} />
                  <Numero texto="PIS — Lucro Real (%)" valor={p.pis_real_percentual} mudar={(v) => fiscal({ pis_real_percentual: n(v) })} />
                  <Numero texto="Cofins — Lucro Real (%)" valor={p.cofins_real_percentual} mudar={(v) => fiscal({ cofins_real_percentual: n(v) })} />
                  <Escolha texto="Split payment" valor={p.split_payment} mudar={(v) => fiscal({ split_payment: v as PeriodoFiscal["split_payment"] })}
                    opcoes={[["nao", "Desativado"], ["integral", "Separar CBS e IBS integrais"], ["liquido_creditos", "Separar CBS e IBS após créditos"]]} />
                </div>
              </Secao>
              <Secao titulo="Impostos sobre a renda e contribuição previdenciária">
                <div className={grade}>
                  <Numero texto="Presunção do Lucro Presumido (%)" valor={p.presuncao_percentual} mudar={(v) => fiscal({ presuncao_percentual: n(v) })} />
                  <Numero texto="IRPJ (%)" valor={p.irpj_percentual} mudar={(v) => fiscal({ irpj_percentual: n(v) })} />
                  <Numero texto="CSLL (%)" valor={p.csll_percentual} mudar={(v) => fiscal({ csll_percentual: n(v) })} />
                  <Numero texto="Adicional de IRPJ (%)" valor={p.adicional_irpj_percentual} mudar={(v) => fiscal({ adicional_irpj_percentual: n(v) })} />
                  <Numero texto="Limite mensal do adicional de IRPJ (R$)" moeda valor={p.limite_adicional_centavos} mudar={(v) => fiscal({ limite_adicional_centavos: n(v) })} />
                  <Numero texto="CPRB (%)" valor={p.cprb_percentual} mudar={(v) => fiscal({ cprb_percentual: n(v) })} />
                </div>
                <Marcar texto="Incluir CBS e IBS na base de IRPJ e CSLL" valor={p.incluir_cbs_ibs_base} mudar={(v) => fiscal({ incluir_cbs_ibs_base: v })} />
              </Secao>
              <Secao titulo="Retenções na fonte">
                <div className={grade}>
                  <Numero texto="Retenção de IRRF (%)" valor={p.retencao_irrf_percentual} mudar={(v) => fiscal({ retencao_irrf_percentual: n(v) })} />
                  <Numero texto="Retenção de CSLL (%)" valor={p.retencao_csll_percentual} mudar={(v) => fiscal({ retencao_csll_percentual: n(v) })} />
                  <Numero texto="Retenção de PIS (%)" valor={p.retencao_pis_percentual} mudar={(v) => fiscal({ retencao_pis_percentual: n(v) })} />
                  <Numero texto="Retenção de Cofins (%)" valor={p.retencao_cofins_percentual} mudar={(v) => fiscal({ retencao_cofins_percentual: n(v) })} />
                  <Numero texto="Dispensar retenções até (R$)" moeda valor={p.dispensa_retencao_centavos} mudar={(v) => fiscal({ dispensa_retencao_centavos: n(v) })} />
                  <Escolha texto="Base das retenções federais" valor={p.base_retencao} mudar={(v) => fiscal({ base_retencao: v as PeriodoFiscal["base_retencao"] })}
                    opcoes={[["total", "Valor total da nota"], ["sem_cbs_ibs", "Valor sem CBS e IBS"]]} />
                </div>
                <Marcar texto="Dispensar retenções federais quando a AHR ou o pagador estiver no Simples Nacional" valor={p.dispensar_retencao_simples} mudar={(v) => fiscal({ dispensar_retencao_simples: v })} />
                {p.inicio >= "2027-01-01" && p.inicio < "2027-03-01" && <p className="text-sm text-amber-800">Confirme com a contabilidade se há retenção de PIS e Cofins em janeiro e fevereiro de 2027.</p>}
              </Secao>
              <Secao titulo="Confirmação">
                <Marcar texto="Confirmei o regime tributário e as regras desta vigência" valor={p.confirmado} mudar={(v) => fiscal({ confirmado: v })} />
                {c.periodos_fiscais.length > 1 && <div><Button type="button" variant="outline" size="sm" onClick={() => {
                  mudar((x) => { x.periodos_fiscais.splice(periodo, 1); });
                  setPeriodo(0);
                }}>Excluir esta vigência</Button></div>}
              </Secao>
            </div>}

            <Secao titulo="ISS por município">
              <Texto texto="Município da AHR (código IBGE)" valor={c.municipio_ahr} mudar={(v) => mudar((x) => { x.municipio_ahr = v ?? ""; })} />
              {c.regras_iss.map((r, i) => (
                <div key={i} className="grid gap-3 rounded-md border p-3 sm:grid-cols-4">
                  <Texto texto="Código IBGE do município" valor={r.municipio_ibge} mudar={(v) => mudar((x) => { x.regras_iss[i].municipio_ibge = v ?? ""; })} />
                  <Numero texto="Alíquota de ISS (%)" valor={r.aliquota_percentual} mudar={(v) => mudar((x) => { x.regras_iss[i].aliquota_percentual = n(v); })} />
                  <div className="flex items-center"><Marcar texto="Tomador retém ISS" valor={r.reter} mudar={(v) => mudar((x) => { x.regras_iss[i].reter = v; })} /></div>
                  <div className="flex items-end"><Button type="button" variant="outline" size="sm" onClick={() => mudar((x) => { x.regras_iss.splice(i, 1); })}>Remover município</Button></div>
                </div>
              ))}
              <div><Button type="button" variant="outline" onClick={() => mudar((x) => { x.regras_iss.push({ municipio_ibge: "", aliquota_percentual: 5, reter: false }); })}>Adicionar município</Button></div>
            </Secao>

            <Secao titulo="NFS-e" descricao="A produção restrita usa sempre o leiaute 1.02. Em produção, cada leiaute é enviado ao seu próprio endereço.">
              <Escolha texto="Leiaute da NFS-e" valor={c.nfse.leiaute} mudar={(v) => mudar((x) => { x.nfse.leiaute = v as "1.01" | "1.02"; })}
                opcoes={[["1.02", "1.02 — NT 009"], ["1.01", "1.01 — leiaute anterior"]]} />
              <Marcar texto="Informar a alíquota de ISS na NFS-e" valor={c.nfse.informar_aliquota_iss} mudar={(v) => mudar((x) => { x.nfse.informar_aliquota_iss = v; })} />
              <Marcar texto="Informar CBS e IBS nas notas do Simples Nacional unificado" valor={c.nfse.destacar_ibs_cbs_simples} mudar={(v) => mudar((x) => { x.nfse.destacar_ibs_cbs_simples = v; })} />
              <Marcar texto="Aplicar estas regras fiscais às demais NFS-e do ERP" valor={c.nfse.aplicar_outras_notas} mudar={(v) => mudar((x) => { x.nfse.aplicar_outras_notas = v; })} />
              <p className="text-xs text-muted-foreground">Com esta opção desmarcada, as demais notas continuam sendo emitidas como Simples Nacional. Com ela marcada, as retenções federais configuradas são aplicadas às pessoas jurídicas.</p>
            </Secao>
          </div>

          <div hidden={aba !== "fornecedores"} className="grid min-w-0 gap-4">
            <Secao titulo="Fornecedores" descricao="Defina o crédito tributário e as retenções de cada fornecedor. Confirme o regime real de cada um.">
              {c.fornecedores.map((f, i) => (
                <details key={i} className="rounded-md border p-3">
                  <summary className="cursor-pointer text-sm font-medium">{f.nome} <span className="font-normal text-muted-foreground">· {CREDITOS_FORNECEDOR[f.credito]}</span></summary>
                  <div className="mt-3 grid gap-3">
                    <div className={grade}>
                      <Texto texto="Nome do fornecedor" valor={f.nome} mudar={(v) => fornecedor(i, { nome: v ?? "" })} />
                      <Texto texto="Identificador no portal" valor={f.id} desabilitado mudar={() => {}} />
                      <Escolha texto="Crédito tributário" valor={f.credito} opcoes={CREDITOS_FORNECEDOR} mudar={(v) => fornecedor(i, { credito: v as FornecedorGlobal["credito"] })} />
                      {f.credito === "personalizado" && <Numero texto="Crédito personalizado (%)" valor={f.credito_personalizado_percentual} mudar={(v) => fornecedor(i, { credito_personalizado_percentual: n(v) })} />}
                      <Numero texto="ISS do fornecedor (%)" valor={f.iss_percentual} mudar={(v) => fornecedor(i, { iss_percentual: n(v) })} />
                      <Numero texto="IRRF retido do fornecedor (%)" valor={f.retencao_irrf_percentual} mudar={(v) => fornecedor(i, { retencao_irrf_percentual: n(v) })} />
                      <Numero texto="CSLL retida do fornecedor (%)" valor={f.retencao_csll_percentual} mudar={(v) => fornecedor(i, { retencao_csll_percentual: n(v) })} />
                    </div>
                    <div><Button type="button" size="sm" variant="outline" onClick={() => {
                      if (c.fornecedores.length && c.produtos.some((s) => s.fornecedor === f.id || s.fornecedor_alternativo === f.id)) {
                        setErro(`O fornecedor ${f.nome} está vinculado a um serviço.`); return;
                      }
                      setErro("");
                      mudar((x) => { x.fornecedores.splice(i, 1); });
                      setFormulario((v) => v + 1);
                    }}>Remover fornecedor</Button></div>
                  </div>
                </details>
              ))}
            </Secao>
            <Secao titulo="Adicionar fornecedor">
              <div className={grade}>
                <Texto texto="Identificador do novo fornecedor" ajuda="Letras minúsculas, números ou _, começando por uma letra." valor={novoFornecedor.id} mudar={(v) => setNovoFornecedor({ ...novoFornecedor, id: v ?? "" })} />
                <Texto texto="Nome do novo fornecedor" valor={novoFornecedor.nome} mudar={(v) => setNovoFornecedor({ ...novoFornecedor, nome: v ?? "" })} />
              </div>
              <div><Button type="button" variant="outline" onClick={() => {
                const id = novoFornecedor.id.trim();
                if (!PADRAO_FORNECEDOR_PORTAL.test(id)) { setErro(MENSAGEM_FORNECEDOR_PORTAL); return; }
                if (!novoFornecedor.nome.trim()) { setErro("Informe o nome do fornecedor."); return; }
                if (c.fornecedores.some((f) => f.id === id)) { setErro("Já existe um fornecedor com esse identificador."); return; }
                setErro("");
                mudar((x) => { x.fornecedores.push(fornecedorPadrao(id, novoFornecedor.nome.trim())); });
                setNovoFornecedor({ id: "", nome: "" });
              }}>Adicionar fornecedor</Button></div>
            </Secao>
            <Secao titulo="Despesas adicionais e créditos" descricao="Informe somente despesas adicionais do portal. A infraestrutura e os serviços que a AHR já possui ficam fora desta estimativa.">
              <div className={grade}>
                <Numero texto="Falhas com custo (%)" valor={c.despesas.falhas_percentual} mudar={(v) => mudar((x) => { x.despesas.falhas_percentual = n(v); })} />
                <Numero texto="Inadimplência (%)" valor={c.despesas.inadimplencia_percentual} mudar={(v) => mudar((x) => { x.despesas.inadimplencia_percentual = n(v); })} />
                <Numero texto="Tarifa de Pix (%)" valor={c.despesas.pix_percentual} mudar={(v) => mudar((x) => { x.despesas.pix_percentual = n(v); })} />
                <Numero texto="Tarifa máxima de Pix (R$)" moeda valor={c.despesas.pix_maximo_centavos} mudar={(v) => mudar((x) => { x.despesas.pix_maximo_centavos = n(v); })} />
                <Numero texto="Tarifa de boleto (R$)" moeda valor={c.despesas.boleto_centavos} mudar={(v) => mudar((x) => { x.despesas.boleto_centavos = n(v); })} />
                <Numero texto="Outras receitas anuais da AHR (R$)" moeda valor={c.despesas.outras_receitas_anuais_centavos} mudar={(v) => mudar((x) => { x.despesas.outras_receitas_anuais_centavos = n(v); })} />
                <Numero texto="Crédito do Simples — Anexo III (%)" valor={c.despesas.credito_simples_iii_percentual} mudar={(v) => mudar((x) => { x.despesas.credito_simples_iii_percentual = n(v); })} />
                <Numero texto="Crédito do Simples — Anexo V (%)" valor={c.despesas.credito_simples_v_percentual} mudar={(v) => mudar((x) => { x.despesas.credito_simples_v_percentual = n(v); })} />
              </div>
              {c.despesas.adicionais.map((e, i) => (
                <div key={i} className="grid gap-3 rounded-md border p-3 sm:grid-cols-3">
                  <Texto texto="Descrição da despesa" valor={e.nome} mudar={(v) => mudar((x) => { x.despesas.adicionais[i].nome = v ?? ""; })} />
                  <Numero texto="Valor mensal (R$)" moeda valor={e.valor_centavos} mudar={(v) => mudar((x) => { x.despesas.adicionais[i].valor_centavos = n(v); })} />
                  <div className="flex items-end"><Button type="button" variant="outline" size="sm" onClick={() => mudar((x) => { x.despesas.adicionais.splice(i, 1); })}>Remover despesa</Button></div>
                </div>
              ))}
              <div><Button type="button" variant="outline" onClick={() => mudar((x) => { x.despesas.adicionais.push({ nome: "", valor_centavos: 0 }); })}>Adicionar despesa</Button></div>
            </Secao>
          </div>

          <div hidden={aba !== "pagador"} className="grid min-w-0 gap-4">
            <Secao titulo="Pagador" descricao="A Acesys é a única pagadora das faturas mensais do portal.">
              <div className={grade}>
                <Escolha texto="Cadastro da Acesys" valor={c.pagador.erp_cliente_id}
                  opcoes={[["", "Selecione"], ...d.clientes.filter((x) => x.cliente || x.id === c.pagador.erp_cliente_id).map((x): [string, string] => [x.id, `${x.nome}${x.documento ? ` — ${x.documento}` : ""}`])]}
                  mudar={(v) => mudar((x) => { x.pagador = { erp_cliente_id: v || null, razao_social: null, municipio_ibge: null }; })} />
                <Texto texto="Razão social na NFS-e" nulo valor={c.pagador.razao_social} mudar={(v) => mudar((x) => { x.pagador.razao_social = v; })} ajuda="Vazio: usa o nome do cadastro." />
                <Texto texto="Município da Acesys (código IBGE)" nulo valor={c.pagador.municipio_ibge} mudar={(v) => mudar((x) => { x.pagador.municipio_ibge = v; })} ajuda="Vazio: identifica o município pelo endereço do cadastro." />
              </div>
              {pagador && <p className="text-sm text-muted-foreground">
                CNPJ: {pagador.documento || "não informado"} · {pagador.cidade || "cidade não informada"}{pagador.uf ? `/${pagador.uf}` : ""} ·{" "}
                <Link className="underline" to="/pessoas">Editar dados fiscais em Pessoas</Link>
              </p>}
            </Secao>
            <Secao titulo="Faturamento mensal">
              <div className={grade}>
                <Escolha texto="Meio de pagamento" valor={c.faturamento.meio} opcoes={[["pix", "Pix"], ["boleto", "Boleto"]]} mudar={(v) => mudar((x) => { x.faturamento.meio = v as "pix" | "boleto"; })} />
                <Numero texto="Dia de vencimento" valor={c.faturamento.dia_vencimento} mudar={(v) => mudar((x) => { x.faturamento.dia_vencimento = n(v); })} />
                <Numero texto="Mensalidade cobrada da Acesys (R$)" moeda valor={c.faturamento.mensalidade_centavos} mudar={(v) => mudar((x) => { x.faturamento.mensalidade_centavos = n(v); })} />
                <Texto texto="E-mail de cobrança" tipo="email" nulo valor={c.faturamento.contato_cobranca} mudar={(v) => mudar((x) => { x.faturamento.contato_cobranca = v; })} />
                <Escolha texto="Emissão da cobrança" valor={c.faturamento.emissao} opcoes={[["aprovacao", "Após aprovação do financeiro"], ["automatica", "Automática no fechamento"]]}
                  mudar={(v) => mudar((x) => { x.faturamento.emissao = v as "aprovacao" | "automatica"; })} />
                <Escolha texto="Emissão da NFS-e" valor={c.faturamento.nfse} opcoes={[["manual", "Manual"], ["consumo", "No fechamento do mês"], ["pagamento", "Após o pagamento"]]}
                  mudar={(v) => mudar((x) => { x.faturamento.nfse = v as "manual" | "consumo" | "pagamento"; })} />
                <Escolha texto="Centro de custo" valor={c.faturamento.centro_custo}
                  opcoes={[["", "Padrão do portal"], ...d.centros.filter((x) => x.ativo || x.id === c.faturamento.centro_custo).map((x): [string, string] => [x.id, x.nome])]}
                  mudar={(v) => mudar((x) => { x.faturamento.centro_custo = v || null; })} />
              </div>
            </Secao>
            <Secao titulo="Limites do portal" descricao="Limites padrão aplicados pelo portal a cada cliente final. A Acesys administra os saldos dos clientes finais.">
              <div className={grade}>
                <Numero texto="Limite mensal (R$)" moeda nulo placeholder="Sem limite" valor={c.limite_mensal_centavos} mudar={(v) => mudar((x) => { x.limite_mensal_centavos = v; })} />
                <Numero texto="Limite diário (R$)" moeda nulo placeholder="Sem limite" valor={c.limite_diario_centavos} mudar={(v) => mudar((x) => { x.limite_diario_centavos = v; })} />
                <Numero texto="Alerta de saldo (R$)" moeda nulo valor={c.alerta_saldo_centavos} mudar={(v) => mudar((x) => { x.alerta_saldo_centavos = v; })} />
              </div>
              <Marcar texto="Permitir consultas de documentos não cadastrados no Acesys" valor={c.permitir_nao_cadastrados} mudar={(v) => mudar((x) => { x.permitir_nao_cadastrados = v; })} />
            </Secao>
          </div>

          <div hidden={aba !== "simulacao"}>
            {aba === "simulacao" && <Simulacao c={c} aplicar={(i, preco) => { produto(i, { preco_centavos: preco }); toast.success("Preço aplicado ao formulário. Salve para confirmar."); }} />}
          </div>
        </fieldset>

        {aba === "faturamento" && (
          <div className="grid min-w-0 gap-4">
            <PortalCobrancas clienteId="global" />
            <Secao titulo="Fechamentos mensais">
              {d.meses.length === 0 && <p className="text-sm text-muted-foreground">Nenhum resumo mensal recebido do portal.</p>}
              <ul className="grid gap-2">
                {d.meses.map((m) => (
                  <li key={m.mes} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
                    <span>{m.mes.split("-").reverse().join("/")} · revisão {m.revisao} · {m.fechado ? "Fechado" : "Aberto"}</span>
                    {m.fechado && <Button type="button" size="sm" variant="outline" onClick={() => { setLiberar(m.mes); setMotivo(""); }}>Liberar mês</Button>}
                    {liberar === m.mes && (
                      <div className="grid w-full gap-2">
                        <p className="text-muted-foreground">Cancele antes a cobrança e a NFS-e. Depois, o portal poderá enviar uma nova revisão.</p>
                        <Texto texto="Motivo para liberar o mês" valor={motivo} mudar={(v) => setMotivo(v ?? "")} />
                        <div className="flex gap-2">
                          <Button type="button" size="sm" disabled={ocupado} onClick={() => void acao({ acao: "liberar_mes", mes: m.mes, motivo }, "Mês liberado.")}>Confirmar liberação</Button>
                          <Button type="button" size="sm" variant="outline" onClick={() => setLiberar(null)}>Voltar</Button>
                        </div>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Secao>
          </div>
        )}

        {aba === "historico" && (
          <div className="grid min-w-0 gap-4">
            <Secao titulo="Versões dos parâmetros globais">
              {d.historico.length === 0 && <p className="text-sm text-muted-foreground">Nenhuma versão salva.</p>}
              <ul className="grid gap-2">
                {d.historico.map((h) => (
                  <li key={h.versao} className="rounded-md border p-3 text-sm">
                    <details>
                      <summary className="cursor-pointer">
                        <strong>Versão {h.versao}</strong> · vigência {dataHora(h.configuracao.vigente_desde)} · {situacao(h)}
                        <span className="block text-xs text-muted-foreground">Salva por {h.alterado_por} em {dataHora(h.criado_em)} (Brasília)</span>
                      </summary>
                      <div className="mt-3 grid gap-2">
                        <p>Portal {h.configuracao.ativo ? "ativo" : "inativo"}</p>
                        {h.configuracao.produtos.filter((s) => s.ativo).map((s) => (
                          <p key={s.produto}>{s.nome}: {brl(s.preco_centavos)} · custo {brl(s.custo_centavos)} · Acesys {s.participacao_acesys_percentual.toLocaleString("pt-BR")}%</p>
                        ))}
                        {h.erro && <p className="text-destructive">{h.erro}</p>}
                        <div><Button type="button" size="sm" variant="outline" onClick={() => {
                          if (alterado && !window.confirm("Descartar as alterações não salvas?")) return;
                          reiniciar(d, h.configuracao);
                          setAlterado(true);
                          setPeriodo(0);
                          setParams({}, { replace: true });
                        }}>Usar esta versão como base</Button></div>
                      </div>
                    </details>
                  </li>
                ))}
              </ul>
            </Secao>
            <Secao titulo="Configurações anteriores por cliente" descricao="Dados preservados somente para consulta. As cobranças anteriores continuam disponíveis no cadastro de cada cliente.">
              {d.legado.length === 0 && <p className="text-sm text-muted-foreground">Não há configurações anteriores por cliente.</p>}
              {d.legado.map((l) => <Legado key={`${l.cliente_id}:${l.versao}`} titulo={`${l.cliente} · versão ${l.versao} · ${dataHora(l.criado_em)}`} evento={l.evento} />)}
              {d.precos_anteriores.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer font-medium">Tabela de preços anterior</summary>
                  <ul className="mt-2 grid gap-1">{d.precos_anteriores.map((x) => <li key={x.produto}>{nomeProduto(x.produto)}: {brl(Number(x.preco_centavos))}</li>)}</ul>
                </details>
              )}
            </Secao>
          </div>
        )}

        {erro && <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-destructive">{erro}</p>}

        {aba !== "faturamento" && aba !== "historico" && (
          <div className="z-10 flex flex-wrap sm:sticky sm:bottom-0 items-end justify-between gap-2 rounded-lg border bg-background p-2 shadow-md sm:p-3">
            <div className="flex min-w-0 flex-wrap items-end gap-2 sm:gap-3">
              <div className="w-40"><Escolha texto="Aplicação" valor={agendado ? "agendar" : "agora"} mudar={(v) => setAgendado(v === "agendar")}
                opcoes={[["agora", "Imediatamente"], ["agendar", "Agendar"]]} /></div>
              {agendado && <Texto texto="Início (horário de Brasília)" tipo="datetime-local" valor={agenda} mudar={(v) => setAgenda(v ?? "")} />}
              {alterado && <span className="pb-2 text-sm text-muted-foreground">Alterações não salvas</span>}
            </div>
            <Button type="button" disabled={ocupado} onClick={() => void salvar()}>{ocupado ? "Salvando…" : "Salvar parâmetros globais"}</Button>
          </div>
        )}
      </div>
    </Invalidos.Provider>
  );
}

function situacao(v: Versao): string {
  switch (v.status) {
    case "pendente": return "Pendente de envio";
    case "aplicado": return "Aplicada no portal";
    case "agendado": return v.configuracao.vigente_desde && Date.parse(v.configuracao.vigente_desde) > Date.now() ? "Agendada no portal" : "Recebida pelo portal";
    case "local": return "Salva somente no ERP, sem pagador";
    case "ignorado": return "Ignorada pelo portal";
    case "substituido": return "Substituída";
    default: return v.status;
  }
}

function Participacao({ valor, mudar }: { valor: number; mudar: (v: number | null) => void }) {
  const [outro, setOutro] = useState(![10, 15, 20].includes(valor));
  useEffect(() => {
    if ([10, 15, 20].includes(valor)) setOutro(false);
  }, [valor]);
  const fixo = !outro && [10, 15, 20].includes(valor);
  return (
    <div className="grid min-w-0 content-start gap-2">
      <Escolha texto="Participação da Acesys" valor={fixo ? String(valor) : "outro"}
        opcoes={[["10", "10%"], ["15", "15%"], ["20", "20%"], ["outro", "Outro percentual"]]}
        mudar={(v) => {
          if (v === "outro") setOutro(true);
          else { setOutro(false); mudar(Number(v)); }
        }} />
      {!fixo && <Numero texto="Outro percentual da Acesys (%)" valor={valor} mudar={mudar} />}
    </div>
  );
}

function AplicarParticipacao({ aplicar }: { aplicar: (v: number) => void }) {
  const [valor, setValor] = useState<number | null>(15);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div className="w-44"><Numero texto="Participação para todos (%)" valor={valor} mudar={setValor} /></div>
      <Button type="button" variant="outline" disabled={valor == null || valor < 0 || valor >= 100}
        onClick={() => { if (valor != null) aplicar(valor); }}>Aplicar a todos os serviços</Button>
    </div>
  );
}

function Simulacao({ c, aplicar }: { c: ConfiguracaoGlobal; aplicar: (i: number, preco: number) => void }) {
  const [indice, setIndice] = useState(() => Math.max(0, c.produtos.findIndex((p) => p.ativo)));
  const [data, setData] = useState(hojeGlobal);
  const [quantidade, setQuantidade] = useState<number | null>(1000);
  const [meta, setMeta] = useState<number | null>(200000);
  const [regime, setRegime] = useState("");
  const [sugerido, setSugerido] = useState<number | null>(null);
  const [erro, setErro] = useState("");
  const s = c.produtos[indice];
  let resultado: CalculoFiscal | null = null;
  let aviso = "";
  try {
    if (!s) aviso = "Cadastre um serviço.";
    else if (s.preco_centavos == null || s.custo_centavos == null) aviso = "Informe o custo e o preço final do serviço para simular.";
    else if (!quantidade || !Number.isSafeInteger(quantidade) || quantidade < 1) aviso = "Informe uma quantidade inteira de consultas.";
    else {
      periodoFiscal(c, data);
      resultado = simularProduto(c, data, s, quantidade, s.preco_centavos, (regime || undefined) as Regime | undefined);
    }
  } catch (e) { aviso = e instanceof Error ? e.message : "Não foi possível simular."; }

  const comparacao = s && quantidade && quantidade > 0 && s.preco_centavos != null && s.custo_centavos != null
    ? (Object.keys(REGIMES) as Regime[]).flatMap((r) => {
      try { return [{ r, c: simularProduto(c, data, s, quantidade, s.preco_centavos, r) }]; } catch { return []; }
    }) : [];

  return (
    <div className="grid min-w-0 gap-4">
      <Secao titulo="Simulação de preços e impostos" descricao="Usa os valores do formulário, inclusive os ainda não salvos. A simulação não altera cobranças.">
        <div className={grade}>
          <Escolha texto="Serviço simulado" valor={String(indice)} mudar={(v) => { setIndice(Number(v)); setSugerido(null); }}
            opcoes={c.produtos.map((p, i): [string, string] => [String(i), p.nome])} />
          <Texto texto="Data da simulação" tipo="date" valor={data} mudar={(v) => { setData(v ?? ""); setSugerido(null); }} />
          <Numero texto="Consultas no mês" valor={quantidade} mudar={(v) => { setQuantidade(v); setSugerido(null); }} />
          <Escolha texto="Regime simulado da AHR" valor={regime} mudar={(v) => { setRegime(v); setSugerido(null); }}
            opcoes={[["", "Conforme a vigência fiscal"], ...Object.entries(REGIMES)]} />
        </div>
        {resultado ? <ResumoFiscal c={resultado} /> : <p className="text-sm text-muted-foreground">{aviso}</p>}
      </Secao>
      <Secao titulo="Sugestão de preço">
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full sm:w-60"><Numero texto="Meta de lucro mensal da AHR (R$)" moeda valor={meta} mudar={(v) => { setMeta(v); setSugerido(null); }} /></div>
          <Button type="button" variant="outline" disabled={!s} onClick={() => {
            setErro("");
            try {
              if (!s || meta == null || !quantidade) throw new Error("Informe a quantidade e a meta de lucro.");
              const config = structuredClone(c);
              if (regime) {
                const atual = periodoFiscal(config, data);
                atual.regime_ahr = regime as Regime;
              }
              setSugerido(sugerirPreco(config, data, s, quantidade, meta));
            } catch (e) { setErro(e instanceof Error ? e.message : "Não foi possível sugerir um preço."); }
          }}>Sugerir preço</Button>
        </div>
        {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
        {sugerido != null && s && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <p>Preço final sugerido: <strong>{brl(sugerido)}</strong></p>
            <Button type="button" size="sm" variant="outline" onClick={() => aplicar(indice, sugerido)}>Usar preço sugerido</Button>
          </div>
        )}
      </Secao>
      {comparacao.length > 0 && (
        <Secao titulo="Comparação entre regimes">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead><tr className="border-b"><th className="p-2">Regime</th><th className="p-2 text-right">Impostos</th><th className="p-2 text-right">Retenções</th><th className="p-2 text-right">Líquido a cobrar</th><th className="p-2 text-right">Lucro estimado</th></tr></thead>
              <tbody>
                {comparacao.map(({ r, c: x }) => (
                  <tr key={r} className="border-b">
                    <td className="p-2">{REGIMES[r]}</td>
                    <td className="whitespace-nowrap p-2 text-right">{brl(x.impostos_centavos)}</td>
                    <td className="whitespace-nowrap p-2 text-right">{brl(x.retencoes_centavos)}</td>
                    <td className="whitespace-nowrap p-2 text-right">{brl(x.valor_liquido_centavos)}</td>
                    <td className="whitespace-nowrap p-2 text-right">{brl(x.lucro_centavos)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Secao>
      )}
    </div>
  );
}

export function Legado({ titulo, evento }: { titulo: string; evento: EventoPortal }) {
  return (
    <details className="rounded-md border p-3 text-sm">
      <summary className="cursor-pointer break-words">{titulo}</summary>
      <div className="mt-2 grid gap-1">
        <p>{evento.ativo ? "Estava ativo" : "Estava inativo"} · {evento.faturamento?.modalidade === "pre_pago" ? "Pré-pago" : "Pós-pago"}</p>
        {(evento.produtos ?? []).map((p) => <p key={p.produto}>{nomeProduto(p.produto)}: {p.usar_preco_padrao ? "preço padrão" : brl(p.preco_centavos)}</p>)}
        {Boolean(evento.mensalidade_centavos) && <p>Mensalidade: {brl(evento.mensalidade_centavos)}</p>}
      </div>
    </details>
  );
}
