import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AvisoConsulta, Campo, Pill, TituloPagina, dataBr, executar } from "@/components/erp/apresentacao";
import { useAuth } from "@/lib/auth-context";
import { listarClientesFinanceiros } from "@/services/erp/api";
import { consultoresDistintos, filtrarVisitas } from "@/services/erp/visita";
import { duplicarUltimaVisita, listarVisitas } from "@/services/erp/visita-api";

const FILTRO_INICIAL = { clienteId: "todos", data: "", consultor: "todos", status: "todos" };

export function VisitasPage() {
  const { canEdit } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [filtro, setFiltro] = useState(FILTRO_INICIAL);
  const visitas = useQuery({ queryKey: ["erp", "visitas"], queryFn: listarVisitas });
  const clientes = useQuery({ queryKey: ["erp", "clientes"], queryFn: listarClientesFinanceiros });
  const linhas = useMemo(() => filtrarVisitas(visitas.data ?? [], filtro), [visitas.data, filtro]);
  const consultores = useMemo(() => consultoresDistintos(visitas.data ?? []), [visitas.data]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <TituloPagina
          titulo="Visitas técnicas"
          descricao="Relatório de visita técnica e implantação. O rascunho vira PDF e segue por e-mail quando estiver finalizado."
        />
        {canEdit && (
          <Button asChild>
            <Link to="/visitas/nova">Nova visita técnica</Link>
          </Button>
        )}
      </div>
      <AvisoConsulta erro={visitas.error ?? clientes.error} />
      <Card>
        <CardContent className="grid gap-3 py-4 md:grid-cols-4">
          <Campo label="Cliente">
            <Select value={filtro.clienteId} onValueChange={(clienteId) => setFiltro({ ...filtro, clienteId })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                {(clientes.data ?? []).map((cliente) => (
                  <SelectItem key={cliente.id} value={cliente.id}>{cliente.nome}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Campo>
          <Campo label="Data da visita">
            <Input type="date" value={filtro.data} onChange={(event) => setFiltro({ ...filtro, data: event.target.value })} />
          </Campo>
          <Campo label="Consultor">
            <Select value={filtro.consultor} onValueChange={(consultor) => setFiltro({ ...filtro, consultor })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                {consultores.map((consultor) => (
                  <SelectItem key={consultor} value={consultor}>{consultor}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Campo>
          <Campo label="Status">
            <Select value={filtro.status} onValueChange={(status) => setFiltro({ ...filtro, status })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="todos">Todos</SelectItem>
                <SelectItem value="rascunho">Rascunho</SelectItem>
                <SelectItem value="finalizado">Finalizado</SelectItem>
                <SelectItem value="enviado">Enviado ao Cliente</SelectItem>
              </SelectContent>
            </Select>
          </Campo>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="py-4">
          {visitas.isLoading ? (
            <p className="text-sm text-muted-foreground">Carregando…</p>
          ) : visitas.error ? null : linhas.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma visita técnica.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 pr-3 font-medium">Código</th>
                    <th className="py-2 pr-3 font-medium">Cliente</th>
                    <th className="py-2 pr-3 font-medium">Data</th>
                    <th className="py-2 pr-3 font-medium">Consultor</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 pr-3 font-medium">Impeditivas</th>
                    <th className="py-2 font-medium">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map((linha) => (
                    <tr key={linha.id} className="border-b last:border-0">
                      <td className="py-2 pr-3 font-medium">
                        <Link className="hover:underline" to={`/visitas/${linha.id}`}>{linha.codigo}</Link>
                      </td>
                      <td className="py-2 pr-3">{linha.clienteNome}</td>
                      <td className="py-2 pr-3">{dataBr(linha.data)}</td>
                      <td className="py-2 pr-3">{linha.consultor}</td>
                      <td className="py-2 pr-3"><Pill valor={linha.status} /></td>
                      <td className="py-2 pr-3">
                        <span
                          className={`inline-flex rounded-md border px-2 py-0.5 text-xs font-medium ${linha.impeditivas ? "border-destructive/40 bg-destructive/10 text-destructive" : ""}`}
                          title="Pendências Impeditivo / Crítico em aberto"
                        >
                          {linha.impeditivas}
                        </span>
                      </td>
                      <td className="py-2">
                        <div className="flex items-center gap-1">
                          <BotaoAcao rotulo="Abrir visita" onClick={() => navigate(`/visitas/${linha.id}`)}>
                            <IconeOlho />
                          </BotaoAcao>
                          {canEdit && (
                            <BotaoAcao
                              rotulo="Duplicar última visita do cliente"
                              onClick={() => {
                                void executar(async () => {
                                  const novo = await duplicarUltimaVisita(linha.clienteId);
                                  await qc.invalidateQueries({ queryKey: ["erp", "visitas"] });
                                  navigate(`/visitas/${novo}`);
                                  return "Rascunho criado a partir da última visita do cliente.";
                                }, "Visita duplicada");
                              }}
                            >
                              <IconeCopiar />
                            </BotaoAcao>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function BotaoAcao({ rotulo, onClick, children }: { rotulo: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      className="inline-flex h-8 w-8 items-center justify-center rounded-md text-foreground hover:bg-accent"
      aria-label={rotulo}
      title={rotulo}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function IconeOlho() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function IconeCopiar() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  );
}
