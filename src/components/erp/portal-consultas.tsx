import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { PortalCobrancas } from "@/components/erp/portal-cobrancas";
import { Legado, requisitarGlobal } from "@/routes/portal-global";
import { formatBrl } from "@/services/erp/domain";
import type { RespostaPortal } from "@/services/erp/portal-consultas";

async function requisitar(clienteId: string): Promise<RespostaPortal> {
  const sessao = await supabase?.auth.getSession();
  const token = sessao?.data.session?.access_token;
  if (!token) throw new Error("Entre de novo.");
  const resposta = await fetch(`/api/clientes/${clienteId}/portal-consultas`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  const corpo = await resposta.json().catch(() => ({}));
  if (!resposta.ok) throw new Error(corpo.message ?? "Não foi possível acessar o histórico do portal.");
  return corpo as RespostaPortal;
}

function dataHora(iso: string | null): string {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short",
  }).format(new Date(iso));
}

export function PortalConsultas({ clienteId }: { clienteId: string; email?: string }) {
  const [historico, setHistorico] = useState(false);
  const consulta = useQuery({
    queryKey: ["erp", "portal-consultas", clienteId],
    queryFn: () => requisitar(clienteId),
    retry: false,
  });
  const global = useQuery({
    queryKey: ["erp", "portal-global-cliente"],
    queryFn: () => requisitarGlobal(),
    retry: false,
  });
  const vigente = global.data?.historico.find((h) => h.versao === global.data?.vigente);
  const pagador = vigente?.configuracao.pagador.erp_cliente_id === clienteId;
  const anteriores = consulta.data?.historico ?? [];
  const agendada = global.data?.historico
    .filter((h) => h.status !== "substituido" && h.configuracao.vigente_desde !== null
      && Date.parse(h.configuracao.vigente_desde) > Date.now())
    .sort((a, b) => Date.parse(a.configuracao.vigente_desde!) - Date.parse(b.configuracao.vigente_desde!) || b.versao - a.versao)[0];
  const erros = [...new Set([
    ...(global.error ? [global.error instanceof Error ? global.error.message : "Não foi possível carregar os parâmetros globais."] : []),
    ...(consulta.error ? [consulta.error instanceof Error ? consulta.error.message : "Não foi possível carregar o histórico."] : []),
  ])];
  const carregando = global.isPending || consulta.isPending;
  const nomePagador = vigente
    ? global.data?.clientes.find((c) => c.id === vigente.configuracao.pagador.erp_cliente_id)?.nome
    : undefined;

  return (
    <div className="grid min-w-0 gap-4">
      <Card>
        <CardContent className="grid gap-3 px-4 py-4 sm:px-6">
          <h2 className="text-lg font-semibold">Portal de consultas</h2>
          {pagador
            ? <p className="text-sm">Esta pessoa é a pagadora das faturas mensais do portal. O CNPJ e o endereço deste cadastro são usados na NFS-e da Acesys.</p>
            : <p className="text-sm">Os serviços de consulta usam parâmetros globais, iguais para todos os clientes. A AHR fatura mensalmente somente a Acesys.</p>}
          <div className="flex flex-wrap gap-2">
            <Link className="inline-flex h-9 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground shadow" to="/parametros/portal-consultas">Abrir parâmetros globais</Link>
            {pagador && <Link className="inline-flex h-9 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium" to="/parametros/portal-consultas?aba=faturamento">Ver faturamento mensal</Link>}
            {!pagador && <Button type="button" variant="outline" onClick={() => setHistorico((v) => !v)}>{historico ? "Ocultar cobranças anteriores" : "Ver cobranças anteriores"}</Button>}
          </div>
          {carregando && <p role="status" className="text-sm text-muted-foreground">Carregando dados do portal…</p>}
          {erros.length > 0 && (
            <div className="grid gap-2">
              {erros.map((erro) => <p key={erro} role="alert" className="text-sm text-destructive">{erro}</p>)}
              <div>
                <Button type="button" variant="outline" disabled={global.isFetching || consulta.isFetching}
                  onClick={() => { void global.refetch(); void consulta.refetch(); }}>
                  Tentar novamente
                </Button>
              </div>
            </div>
          )}
          {global.data && !vigente && (
            <p role="status" className="text-sm text-muted-foreground">
              Ainda não há parâmetros globais vigentes. Abra os parâmetros globais para escolher a Acesys como pagadora e configurar os serviços e preços.
            </p>
          )}
          {agendada && (
            <p role="status" className="text-sm text-muted-foreground">
              A versão {agendada.versao} dos parâmetros globais está agendada para {dataHora(agendada.configuracao.vigente_desde)} (horário de Brasília)
              {agendada.configuracao.pagador.erp_cliente_id === clienteId ? ", com esta pessoa como pagadora." : "."}
            </p>
          )}
          {vigente && (
            <div className="grid min-w-0 gap-3">
              <h3 className="text-sm font-semibold">Parâmetros globais vigentes (somente leitura)</h3>
              <p className="text-sm">
                Portal {vigente.configuracao.ativo ? "ativo" : "inativo"} · Versão {vigente.versao}
                {" · "}Pagador: {nomePagador ?? (vigente.configuracao.pagador.erp_cliente_id ? "Cadastro não encontrado" : "Acesys ainda não definida")}
              </p>
              {!vigente.configuracao.pagador.erp_cliente_id && (
                <p className="text-sm text-muted-foreground">Escolha a Acesys na aba Acesys e faturamento dos parâmetros globais para exibir aqui as cobranças dela.</p>
              )}
              {vigente.status === "pendente" && (
                <p className="text-sm text-muted-foreground">
                  O envio desta versão ao portal está pendente.{vigente.erro ? ` ${vigente.erro}` : ""}
                </p>
              )}
              {vigente.configuracao.produtos.length > 0 ? (
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/50 text-left">
                      <tr>
                        <th className="px-3 py-2 font-medium">Serviço</th>
                        <th className="px-3 py-2 font-medium">Situação</th>
                        <th className="px-3 py-2 font-medium">Preço final</th>
                        <th className="px-3 py-2 font-medium">Participação da Acesys</th>
                      </tr>
                    </thead>
                    <tbody>
                      {vigente.configuracao.produtos.map((p) => (
                        <tr key={p.produto} className="border-t">
                          <td className="px-3 py-2">{p.nome}</td>
                          <td className="px-3 py-2">{p.ativo ? "Ativo" : "Inativo"}</td>
                          <td className="px-3 py-2">{p.preco_centavos == null ? "Não definido" : formatBrl(p.preco_centavos)}</td>
                          <td className="px-3 py-2">{p.participacao_acesys_percentual.toLocaleString("pt-BR")}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="text-sm text-muted-foreground">Nenhum serviço cadastrado nos parâmetros globais.</p>}
              {!pagador && (
                <p className="text-sm text-muted-foreground">
                  A Acesys cobra os clientes finais e armazena os resultados e o consumo detalhado das consultas.
                </p>
              )}
            </div>
          )}
          {anteriores.length > 0 && (
            <div className="grid gap-2">
              <h3 className="text-sm font-semibold">Configurações anteriores (somente leitura)</h3>
              {anteriores.map((v) => (
                <Legado key={v.versao} titulo={`Versão ${v.versao} · ${new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short" }).format(new Date(v.criado_em))}`} evento={v.evento} />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
      {pagador && <PortalCobrancas clienteId={clienteId} />}
      {!pagador && historico && <PortalCobrancas clienteId={clienteId} />}
    </div>
  );
}
