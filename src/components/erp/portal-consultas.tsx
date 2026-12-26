import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { PortalCobrancas } from "@/components/erp/portal-cobrancas";
import { Legado, requisitarGlobal } from "@/routes/portal-global";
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
          {consulta.error && <p role="alert" className="text-sm text-destructive">{consulta.error instanceof Error ? consulta.error.message : "Não foi possível carregar o histórico."}</p>}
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
