import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { PortalCobrancas, requisitarCobrancas } from "@/components/erp/portal-cobrancas";
import { formatBrl } from "@/services/erp/domain";
import {
  PRODUTOS_PORTAL,
  lerValorPortal,
  type ConfiguracaoPortal,
  type EventoPortal,
  type ProdutoPortal,
  type RespostaPortal,
  type VersaoPortal,
} from "@/services/erp/portal-consultas";

const produtos = Object.keys(PRODUTOS_PORTAL) as ProdutoPortal[];
const classeSelect = "flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

type Formulario = {
  naoCadastrados: boolean;
  mensalidade: string;
  diario: string;
  alerta: string;
  nfse: "manual" | "pagamento" | "consumo";
  ativo: boolean;
  agendado: boolean;
  vigente: string;
  produtos: Record<ProdutoPortal, { liberado: boolean; preco: string; limite: string; franquia: string; padrao: boolean }>;
  limite: string;
  modalidade: "pre_pago" | "pos_pago";
  meio: "pix" | "boleto";
  credito: string;
  fechamento: string;
  vencimento: string;
  contato: string;
  emissao: "automatica" | "aprovacao";
  centro: string;
};

function valorTexto(cents: number | null | undefined): string {
  return cents == null ? "" : `${Math.floor(cents / 100)},${String(cents % 100).padStart(2, "0")}`;
}

function horarioBrasilia(iso: string): string {
  return new Date(Date.parse(iso) - 3 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

function dataHora(iso: string): string {
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    dateStyle: "short",
    timeStyle: "short",
  }).format(new Date(iso));
}

function formularioDe(evento: EventoPortal | undefined, email: string): Formulario {
  const b = evento?.faturamento;
  const agendado = Boolean(evento && Date.parse(evento.vigente_desde) > Date.now());
  return {
    naoCadastrados: evento?.permitir_nao_cadastrados ?? false,
    mensalidade: evento?.mensalidade_centavos ? valorTexto(evento.mensalidade_centavos) : "",
    diario: valorTexto(evento?.limite_diario_centavos),
    alerta: valorTexto(evento?.alerta_saldo_centavos),
    nfse: b?.nfse ?? "manual",
    ativo: evento?.ativo ?? false,
    agendado,
    vigente: agendado && evento ? horarioBrasilia(evento.vigente_desde) : "",
    produtos: Object.fromEntries(produtos.map((p) => {
      const item = evento?.produtos.find((x) => x.produto === p);
      return [p, {
        liberado: Boolean(item),
        preco: valorTexto(item?.preco_centavos),
        limite: valorTexto(item?.limite_mensal_centavos),
        franquia: evento?.franquias?.[p] ? String(evento.franquias[p]) : "",
        padrao: item?.usar_preco_padrao === true,
      }];
    })) as Formulario["produtos"],
    limite: valorTexto(evento?.limite_mensal_centavos),
    modalidade: b?.modalidade ?? "pre_pago",
    meio: b?.meio ?? "pix",
    credito: valorTexto(b?.limite_credito_centavos),
    fechamento: b?.dia_fechamento ? String(b.dia_fechamento) : "",
    vencimento: b?.dia_vencimento ? String(b.dia_vencimento) : "",
    contato: evento ? b?.contato_cobranca ?? "" : email,
    emissao: b?.emissao ?? "aprovacao",
    centro: b?.centro_custo ?? "",
  };
}

function configuracaoDe(f: Formulario, anterior?: EventoPortal): ConfiguracaoPortal {
  const limite = (texto: string, nome: string) => texto.trim() ? lerValorPortal(texto, nome) : null;
  let vigente: string | null = null;
  if (f.agendado) {
    if (!f.vigente) throw new Error("Informe a data e a hora de início da vigência.");
    const data = new Date(`${f.vigente}:00-03:00`);
    if (!Number.isFinite(data.getTime())) throw new Error("Data de início da vigência inválida.");
    vigente = anterior && horarioBrasilia(anterior.vigente_desde) === f.vigente
      ? anterior.vigente_desde
      : data.toISOString();
  }
  const faturamento: ConfiguracaoPortal["faturamento"] = {
    modalidade: f.modalidade,
    meio: f.meio,
    emissao: f.emissao,
  };
  if (f.modalidade === "pos_pago") {
    faturamento.limite_credito_centavos = lerValorPortal(f.credito, "Limite de crédito");
    for (const [campo, texto] of [["dia_fechamento", f.fechamento], ["dia_vencimento", f.vencimento]] as const) {
      if (texto.trim()) {
        const dia = Number(texto);
        if (!Number.isInteger(dia) || dia < 1 || dia > 31) throw new Error("Os dias de fechamento e vencimento devem estar entre 1 e 31.");
        faturamento[campo] = dia;
      }
    }
  }
  if (f.contato.trim()) faturamento.contato_cobranca = f.contato.trim();
  if (f.centro) faturamento.centro_custo = f.centro;
  faturamento.nfse = f.nfse;

  const franquias: Partial<Record<ProdutoPortal, number>> = {};
  for (const p of produtos) {
    const t = f.produtos[p].franquia.trim();
    if (!f.produtos[p].liberado || !t) continue;
    const n = Number(t);
    if (!Number.isInteger(n) || n < 0 || n > 1_000_000) throw new Error(`Franquia de ${PRODUTOS_PORTAL[p]}: informe uma quantidade inteira.`);
    if (n > 0) franquias[p] = n;
  }

  return {
    permitir_nao_cadastrados: f.naoCadastrados,
    mensalidade_centavos: f.mensalidade.trim() ? lerValorPortal(f.mensalidade, "Mensalidade") : 0,
    franquias,
    limite_diario_centavos: limite(f.diario, "Limite diário"),
    alerta_saldo_centavos: limite(f.alerta, "Alerta de saldo"),
    vigente_desde: vigente,
    ativo: f.ativo,
    produtos: produtos.filter((p) => f.produtos[p].liberado).map((p) => {
      const item = f.produtos[p];
      const limiteProduto = limite(item.limite, `Limite de ${PRODUTOS_PORTAL[p]}`);
      return {
        produto: p,
        preco_centavos: item.padrao && !item.preco.trim() ? 0 : lerValorPortal(item.preco, `Preço de ${PRODUTOS_PORTAL[p]}`),
        ...(item.padrao ? { usar_preco_padrao: true } : {}),
        ...(limiteProduto !== null ? { limite_mensal_centavos: limiteProduto } : {}),
      };
    }),
    limite_mensal_centavos: limite(f.limite, "Limite mensal"),
    faturamento,
  };
}

class ErroApi extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function requisitar(clienteId: string, dados?: unknown): Promise<RespostaPortal> {
  const sessao = await supabase?.auth.getSession();
  const token = sessao?.data.session?.access_token;
  if (!token) throw new Error("Entre de novo.");
  const resposta = await fetch(`/api/clientes/${clienteId}/portal-consultas`, {
    method: dados === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, ...(dados === undefined ? {} : { "content-type": "application/json" }) },
    body: dados === undefined ? undefined : JSON.stringify(dados),
  });
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new ErroApi(resposta.status, corpo.message ?? "Não foi possível acessar a configuração do portal.");
  return corpo as RespostaPortal;
}

function Rotulo({ texto, children }: { texto: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-sm">
      <span className="font-medium">{texto}</span>
      {children}
    </label>
  );
}

function situacao(v: VersaoPortal): string {
  switch (v.status) {
    case "pendente": return "Pendente de envio";
    case "aplicado": return "Aplicada no portal";
    case "agendado":
      return Date.parse(v.evento.vigente_desde) > Date.now()
        ? `Recebida pelo portal — agendada para ${dataHora(v.evento.vigente_desde)}`
        : "Recebida pelo portal — vigência iniciada";
    case "ignorado": return "Ignorada pelo portal";
    case "substituido": return "Substituída por versão mais recente";
  }
}

export function PortalConsultas({ clienteId, email }: { clienteId: string; email: string }) {
  const consulta = useQuery({
    queryKey: ["erp", "portal-consultas", clienteId],
    queryFn: () => requisitar(clienteId),
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
    gcTime: 0,
  });

  if (consulta.isPending) return <p className="text-sm text-muted-foreground">Carregando configuração do portal…</p>;
  if (!consulta.data) {
    return (
      <Card>
        <CardContent className="grid gap-3 px-4 py-4 sm:px-6">
          <p role="alert" className="text-sm text-destructive">{consulta.error instanceof Error ? consulta.error.message : "Não foi possível carregar a configuração."}</p>
          <div><Button type="button" variant="outline" onClick={() => void consulta.refetch()}>Tentar novamente</Button></div>
        </CardContent>
      </Card>
    );
  }
  return <AbasPortal inicial={consulta.data} clienteId={clienteId} email={email} />;
}

function AbasPortal({ inicial, clienteId, email }: { inicial: RespostaPortal; clienteId: string; email: string }) {
  const [aba, setAba] = useState<"configuracao" | "cobrancas">("configuracao");
  const [revisao, setRevisao] = useState(0);
  const qc = useQueryClient();
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Portal de consultas">
        <Button type="button" role="tab" aria-selected={aba === "configuracao"} variant={aba === "configuracao" ? "default" : "outline"} onClick={() => setAba("configuracao")}>Configuração</Button>
        <Button type="button" role="tab" aria-selected={aba === "cobrancas"} variant={aba === "cobrancas" ? "default" : "outline"} onClick={() => setAba("cobrancas")}>Cobranças e consumo</Button>
      </div>
      <div hidden={aba !== "configuracao"}>
        <Configuracao key={revisao} inicial={qc.getQueryData<RespostaPortal>(["erp", "portal-consultas", clienteId]) ?? inicial} clienteId={clienteId} email={email} />
      </div>
      {aba === "cobrancas" && <PortalCobrancas clienteId={clienteId} onConfiguracaoAlterada={async () => {
        const novos = await requisitar(clienteId);
        qc.setQueryData(["erp", "portal-consultas", clienteId], novos);
        setRevisao((r) => r + 1);
      }} />}
    </div>
  );
}

function Configuracao({ inicial, clienteId, email }: { inicial: RespostaPortal; clienteId: string; email: string }) {
  const qc = useQueryClient();
  const [dados, setDados] = useState(inicial);
  const [form, setForm] = useState(() => formularioDe(inicial.historico[0]?.evento, email));
  const [original, setOriginal] = useState(() => JSON.stringify(formularioDe(inicial.historico[0]?.evento, email)));
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState("");
  const [conflito, setConflito] = useState(false);
  const precos = useQuery({
    queryKey: ["erp", "portal-precos", clienteId],
    queryFn: async () => (await requisitarCobrancas(clienteId)).precos,
    retry: false,
  });
  const precoPadrao = (p: ProdutoPortal): number | undefined => {
    const item = precos.data?.find((x) => x.produto === p);
    return item ? Number(item.preco_centavos) : undefined;
  };
  const atual = dados.historico[0];
  const alterado = JSON.stringify(form) !== original;

  function mudar<K extends keyof Formulario>(campo: K, valor: Formulario[K]) {
    setForm((f) => ({ ...f, [campo]: valor }));
  }

  function mudarProduto(p: ProdutoPortal, patch: Partial<Formulario["produtos"][ProdutoPortal]>) {
    setForm((f) => ({ ...f, produtos: { ...f.produtos, [p]: { ...f.produtos[p], ...patch } } }));
  }

  function aplicar(novos: RespostaPortal, reiniciar: boolean) {
    setDados(novos);
    qc.setQueryData(["erp", "portal-consultas", clienteId], novos);
    if (reiniciar) {
      const f = formularioDe(novos.historico[0]?.evento, email);
      setForm(f);
      setOriginal(JSON.stringify(f));
      setConflito(false);
    }
  }

  async function salvar() {
    setErro("");
    let configuracao: ConfiguracaoPortal;
    try {
      configuracao = configuracaoDe(form, atual?.evento);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Confira os dados informados.");
      return;
    }
    setOcupado(true);
    try {
      const novos = await requisitar(clienteId, { acao: "salvar", versao: atual?.versao ?? 0, configuracao });
      aplicar(novos, true);
      const status = novos.historico[0]?.status;
      if (status === "aplicado" || status === "agendado") toast.success("Configuração salva e enviada ao portal.");
      else toast.warning("Configuração salva no ERP. Confira a situação do envio ao portal.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar.");
      if (e instanceof ErroApi && e.status === 409) setConflito(true);
    } finally {
      setOcupado(false);
    }
  }

  async function recarregar(reenviar: boolean) {
    setOcupado(true);
    setErro("");
    try {
      const novos = await requisitar(clienteId, reenviar ? { acao: "reenviar" } : undefined);
      aplicar(novos, !reenviar);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível carregar a configuração.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="grid min-w-0 gap-4">
      <Card>
        <CardContent className="grid gap-3 px-4 py-4 sm:px-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="break-words text-lg font-semibold">{dados.cliente.nome}</h2>
              <p className="break-all text-xs text-muted-foreground">Identificador para vincular no portal: {clienteId}</p>
            </div>
            {atual && (
              <span role="status" className={`rounded-md border px-2 py-1 text-xs font-medium ${atual.status === "pendente" || atual.status === "ignorado" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-900"}`}>
                Versão {atual.versao} · {situacao(atual)}
              </span>
            )}
          </div>
          {!atual && <p className="text-sm text-muted-foreground">Este cliente ainda não tem configuração do portal. Salve as condições para ativá-lo, sem precisar de proposta comercial.</p>}
          {atual?.erro && <p role="alert" className="text-sm text-destructive">{atual.erro}</p>}
          {atual?.status === "pendente" && (
            <div><Button type="button" variant="outline" size="sm" disabled={ocupado} onClick={() => void recarregar(true)}>Reenviar ao portal</Button></div>
          )}
        </CardContent>
      </Card>

      <form onSubmit={(e) => { e.preventDefault(); void salvar(); }} className="grid min-w-0 gap-4" noValidate>
        <fieldset disabled={ocupado} className="grid min-w-0 gap-4">
          <Card>
            <CardContent className="grid gap-4 px-4 py-4 sm:px-6">
              <h2 className="text-lg font-semibold">Liberação</h2>
              <div className="grid gap-3 md:grid-cols-3">
                <Rotulo texto="Situação do portal">
                  <select className={classeSelect} value={form.ativo ? "ativo" : "suspenso"} onChange={(e) => mudar("ativo", e.target.value === "ativo")}>
                    {dados.cliente.cliente && <option value="ativo">Ativo</option>}
                    <option value="suspenso">Suspenso</option>
                  </select>
                </Rotulo>
                <Rotulo texto="Início da vigência">
                  <select className={classeSelect} value={form.agendado ? "agendado" : "imediato"} onChange={(e) => mudar("agendado", e.target.value === "agendado")}>
                    <option value="imediato">Imediato</option>
                    <option value="agendado">Agendar</option>
                  </select>
                </Rotulo>
                {form.agendado && (
                  <Rotulo texto="Data e hora (Brasília)">
                    <Input type="datetime-local" value={form.vigente} onChange={(e) => mudar("vigente", e.target.value)} />
                  </Rotulo>
                )}
              </div>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={form.naoCadastrados} onChange={(e) => mudar("naoCadastrados", e.target.checked)} />
                Permitir consultas de CPF e CNPJ ainda não cadastrados no Acesys
              </label>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="grid gap-4 px-4 py-4 sm:px-6">
              <div>
                <h2 className="text-lg font-semibold">Consultas, preços e limites</h2>
                <p className="text-sm text-muted-foreground">Marque as consultas liberadas para este cliente. Deixe um limite vazio para não limitar o gasto. Os limites são mensais.</p>
              </div>
              <div className="hidden grid-cols-[1.4fr_1fr_1.2fr_1fr_0.8fr] gap-3 border-b pb-2 text-sm font-medium lg:grid">
                <span>Consulta</span><span>Origem do preço</span><span>Preço por consulta (R$)</span><span>Limite mensal (R$)</span><span>Franquia mensal</span>
              </div>
              <div className="grid gap-3 lg:gap-0">
                {produtos.map((p) => {
                  const item = form.produtos[p];
                  const padrao = precoPadrao(p);
                  return (
                    <div key={p} className="grid grid-cols-2 items-center gap-3 rounded-lg border p-3 lg:grid-cols-[1.4fr_1fr_1.2fr_1fr_0.8fr] lg:rounded-none lg:border-0 lg:border-b lg:px-0 lg:py-2">
                      <label className="col-span-2 flex items-center gap-2 text-sm font-medium lg:col-span-1">
                        <input type="checkbox" className="h-4 w-4" checked={item.liberado} onChange={(e) => {
                          const liberado = e.target.checked;
                          if (liberado && !item.preco.trim() && padrao !== undefined) {
                            mudarProduto(p, { liberado, padrao: true, preco: valorTexto(padrao) });
                          } else mudarProduto(p, { liberado });
                        }} />
                        {PRODUTOS_PORTAL[p]}
                      </label>
                      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                        <span className="lg:sr-only">Origem do preço</span>
                        <select aria-label={`Origem do preço de ${PRODUTOS_PORTAL[p]}`} className={classeSelect} disabled={!item.liberado}
                          value={item.padrao ? "padrao" : "especifico"}
                          onChange={(e) => mudarProduto(p, e.target.value === "padrao"
                            ? { padrao: true, preco: valorTexto(padrao) }
                            : { padrao: false, preco: item.padrao && padrao !== undefined ? valorTexto(padrao) : item.preco })}>
                          <option value="especifico">Específico</option>
                          <option value="padrao">Tabela padrão</option>
                        </select>
                      </label>
                      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                        <span className="lg:sr-only">Preço (R$)</span>
                        <Input aria-label={`Preço de ${PRODUTOS_PORTAL[p]}`} inputMode="decimal" placeholder={item.padrao ? "Sem preço padrão" : "0,00"} disabled={!item.liberado || item.padrao}
                          value={item.padrao && padrao !== undefined ? valorTexto(padrao) : item.preco}
                          onChange={(e) => mudarProduto(p, { preco: e.target.value })} />
                      </label>
                      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                        <span className="lg:sr-only">Limite mensal (R$)</span>
                        <Input aria-label={`Limite mensal de ${PRODUTOS_PORTAL[p]}`} inputMode="decimal" placeholder="Sem limite" disabled={!item.liberado} value={item.limite} onChange={(e) => mudarProduto(p, { limite: e.target.value })} />
                      </label>
                      <label className="grid min-w-0 gap-1 text-xs text-muted-foreground">
                        <span className="lg:sr-only">Franquia mensal</span>
                        <Input aria-label={`Franquia mensal de ${PRODUTOS_PORTAL[p]}`} type="number" min={0} step={1} placeholder="0" disabled={!item.liberado} value={item.franquia} onChange={(e) => mudarProduto(p, { franquia: e.target.value })} />
                      </label>
                    </div>
                  );
                })}
              </div>
              <p className="text-sm text-muted-foreground">A franquia é a quantidade de consultas gratuitas por mês. A tabela padrão é editada em Cobranças e consumo.</p>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Rotulo texto="Limite diário total do cliente (R$)">
                  <Input inputMode="decimal" placeholder="Sem limite" value={form.diario} onChange={(e) => mudar("diario", e.target.value)} />
                </Rotulo>
                <Rotulo texto="Alertar quando o saldo ficar abaixo de (R$)">
                  <Input inputMode="decimal" placeholder="Sem alerta" value={form.alerta} onChange={(e) => mudar("alerta", e.target.value)} />
                </Rotulo>
              </div>
              <div className="md:max-w-sm">
                <Rotulo texto="Limite mensal total do cliente (R$)">
                  <Input inputMode="decimal" placeholder="Sem limite" value={form.limite} onChange={(e) => mudar("limite", e.target.value)} />
                </Rotulo>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="grid gap-4 px-4 py-4 sm:px-6">
              <h2 className="text-lg font-semibold">Faturamento</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <Rotulo texto="Modalidade">
                  <select className={classeSelect} value={form.modalidade} onChange={(e) => mudar("modalidade", e.target.value as Formulario["modalidade"])}>
                    <option value="pre_pago">Pré-pago</option>
                    <option value="pos_pago">Pós-pago mensal</option>
                  </select>
                </Rotulo>
                <Rotulo texto="Meio de pagamento">
                  <select className={classeSelect} value={form.meio} onChange={(e) => mudar("meio", e.target.value as Formulario["meio"])}>
                    <option value="pix">Pix</option>
                    <option value="boleto">Boleto</option>
                  </select>
                </Rotulo>
                {form.modalidade === "pos_pago" && (
                  <>
                    <Rotulo texto="Limite de crédito (R$)">
                      <Input inputMode="decimal" placeholder="0,00" value={form.credito} onChange={(e) => mudar("credito", e.target.value)} />
                    </Rotulo>
                    <Rotulo texto="Dia de fechamento">
                      <Input type="number" min={1} max={31} step={1} placeholder="Opcional" value={form.fechamento} onChange={(e) => mudar("fechamento", e.target.value)} />
                    </Rotulo>
                    <Rotulo texto="Dia de vencimento">
                      <Input type="number" min={1} max={31} step={1} placeholder="Opcional" value={form.vencimento} onChange={(e) => mudar("vencimento", e.target.value)} />
                    </Rotulo>
                  </>
                )}
                <Rotulo texto="Contato para cobrança">
                  <Input maxLength={200} placeholder="E-mail ou telefone" value={form.contato} onChange={(e) => mudar("contato", e.target.value)} />
                </Rotulo>
                <Rotulo texto="Emissão da cobrança">
                  <select className={classeSelect} value={form.emissao} onChange={(e) => mudar("emissao", e.target.value as Formulario["emissao"])}>
                    <option value="aprovacao">Com aprovação do financeiro</option>
                    <option value="automatica">Automática</option>
                  </select>
                </Rotulo>
                <Rotulo texto="Mensalidade (R$)">
                  <Input inputMode="decimal" placeholder="0,00" value={form.mensalidade} onChange={(e) => mudar("mensalidade", e.target.value)} />
                </Rotulo>
                <Rotulo texto="Emissão da NFS-e">
                  <select className={classeSelect} value={form.nfse} onChange={(e) => mudar("nfse", e.target.value as Formulario["nfse"])}>
                    <option value="manual">Manual, pelo financeiro</option>
                    <option value="pagamento">Após a confirmação do pagamento</option>
                    <option value="consumo">Pelo consumo do período</option>
                  </select>
                </Rotulo>
                <Rotulo texto="Centro de custo (opcional)">
                  <select className={classeSelect} value={form.centro} onChange={(e) => mudar("centro", e.target.value)}>
                    <option value="">Nenhum</option>
                    {dados.centros.filter((c) => c.ativo || c.id === form.centro).map((c) => (
                      <option key={c.id} value={c.id}>{c.nome}{c.ativo ? "" : " (inativo)"}</option>
                    ))}
                  </select>
                </Rotulo>
              </div>
              <p className="text-sm text-muted-foreground">
                {form.modalidade === "pre_pago"
                  ? "As consultas utilizam o saldo pré-pago do cliente no portal."
                  : "As consultas utilizam o limite de crédito definido para este cliente."}
              </p>
            </CardContent>
          </Card>

          {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={ocupado || conflito}>{ocupado ? "Aguarde…" : "Salvar e enviar ao portal"}</Button>
            {(alterado || conflito) && (
              <Button type="button" variant="outline" disabled={ocupado} onClick={() => void recarregar(false)}>
                {conflito ? "Recarregar configuração" : "Descartar alterações"}
              </Button>
            )}
          </div>
        </fieldset>
      </form>

      {dados.historico.length > 0 && (
        <Card>
          <CardContent className="px-4 py-4 sm:px-6">
            <details>
              <summary className="cursor-pointer text-lg font-semibold">Histórico de alterações</summary>
              <ol className="mt-3 grid gap-3">
                {dados.historico.slice(0, 20).map((v, i) => (
                  <li key={v.versao} className="min-w-0 rounded-lg border p-3 text-sm">
                    <div className="font-medium">Versão {v.versao} · {situacao(v)}</div>
                    <div className="break-words text-muted-foreground">{dataHora(v.criado_em)} (Brasília) · {v.alterado_por}</div>
                    <ul className="mt-2 grid gap-1 break-words">
                      {diferencas(dados.historico[i + 1]?.evento, v.evento, dados.centros).map((d) => <li key={d}>{d}</li>)}
                    </ul>
                  </li>
                ))}
              </ol>
            </details>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function campos(e: EventoPortal, centros: RespostaPortal["centros"]): Map<string, string> {
  const dinheiro = (v: number | null | undefined, vazio = "Sem limite") => v == null ? vazio : formatBrl(v);
  const b = e.faturamento;
  const mapa = new Map<string, string>([
    ["Portal", e.ativo ? "Ativo" : "Suspenso"],
    ["Início da vigência", dataHora(e.vigente_desde)],
  ]);
  for (const p of produtos) {
    const item = e.produtos.find((x) => x.produto === p);
    mapa.set(PRODUTOS_PORTAL[p], item
      ? `Liberada, ${formatBrl(item.preco_centavos)}, limite mensal: ${dinheiro(item.limite_mensal_centavos)}`
      : "Não liberada");
  }
  mapa.set("Limite mensal total", dinheiro(e.limite_mensal_centavos));
  mapa.set("Modalidade", b.modalidade === "pre_pago" ? "Pré-pago" : "Pós-pago mensal");
  mapa.set("Meio de pagamento", b.meio === "pix" ? "Pix" : "Boleto");
  mapa.set("Limite de crédito", dinheiro(b.limite_credito_centavos, "Não se aplica"));
  mapa.set("Dia de fechamento", b.dia_fechamento ? String(b.dia_fechamento) : "Não informado");
  mapa.set("Dia de vencimento", b.dia_vencimento ? String(b.dia_vencimento) : "Não informado");
  mapa.set("Contato para cobrança", b.contato_cobranca || "Não informado");
  mapa.set("Emissão da cobrança", b.emissao === "automatica" ? "Automática" : "Com aprovação do financeiro");
  mapa.set("Documentos não cadastrados", e.permitir_nao_cadastrados ? "Permitidos" : "Não permitidos");
  mapa.set("Mensalidade", formatBrl(e.mensalidade_centavos ?? 0));
  mapa.set("Limite diário", dinheiro(e.limite_diario_centavos));
  mapa.set("Alerta de saldo", dinheiro(e.alerta_saldo_centavos, "Sem alerta"));
  mapa.set("Franquias mensais", Object.entries(e.franquias ?? {}).filter(([, n]) => Number(n) > 0)
    .map(([p, n]) => `${PRODUTOS_PORTAL[p as ProdutoPortal]}: ${n}`).join(", ") || "Nenhuma");
  mapa.set("Preços da tabela padrão", e.produtos.filter((p) => p.usar_preco_padrao).map((p) => PRODUTOS_PORTAL[p.produto]).join(", ") || "Nenhum");
  mapa.set("Emissão da NFS-e", b.nfse === "pagamento" ? "Após o pagamento" : b.nfse === "consumo" ? "Pelo consumo" : "Manual");
  mapa.set("Centro de custo", b.centro_custo ? centros.find((c) => c.id === b.centro_custo)?.nome ?? b.centro_custo : "Nenhum");
  return mapa;
}

function diferencas(anterior: EventoPortal | undefined, atual: EventoPortal, centros: RespostaPortal["centros"]): string[] {
  const novos = campos(atual, centros);
  if (!anterior) return ["Configuração inicial registrada."];
  const antigos = campos(anterior, centros);
  const lista: string[] = [];
  for (const [nome, valor] of novos) {
    const antes = antigos.get(nome);
    if (antes !== valor) lista.push(`${nome}: ${antes} → ${valor}`);
  }
  return lista.length ? lista : ["Configuração registrada novamente sem alteração nos campos."];
}
