import { DomainError } from "./domain.ts";

export const PROJETO_PADRAO = "Implantação ERP AHR";
export const CONSULTOR_PADRAO = "Fabiano Oliveira Rios";
export const MENSAGEM_SQL_VISITA =
  "Falta criar as tabelas de visita técnica. Rode sql/visitas-tecnicas.sql no SQL Editor do projeto do ERP.";
export const MENSAGEM_SQL_CODIGO =
  "Falta o contador do código da visita. Rode sql/visitas-tecnicas-codigo.sql no SQL Editor do projeto do ERP.";
export const AVISO_EXEMPLO_SEM_CLIENTE =
  "Não há cliente com Andorra no nome. Escolha o cliente antes de salvar.";
export const AVISO_SEM_VISITA_ANTERIOR =
  "Este cliente ainda não tem visita técnica. Nada foi copiado.";

export const MODULOS = [
  "Cadastros Base",
  "Compras / Entradas",
  "Estoque",
  "Controles Gerenciais de Estoque",
  "Vendas e Orçamentos",
  "Faturamento / Fiscal",
  "Financeiro (CP / CR)",
  "Outros",
] as const;
export type ModuloVisita = (typeof MODULOS)[number];

export const MODULOS_PADRAO: ModuloVisita[] = [
  "Cadastros Base",
  "Estoque",
  "Vendas e Orçamentos",
  "Faturamento / Fiscal",
  "Financeiro (CP / CR)",
];

export const ESTAGIOS = [
  "Concluído",
  "Em Revisão / Validação",
  "Levantamento de Requisitos",
  "Parcial (Bloqueado)",
  "Aguardando Liberação",
  "Não Iniciado",
] as const;
export type EstagioVisita = (typeof ESTAGIOS)[number];

export const CRITICIDADES = ["Impeditivo / Crítico", "Alto", "Médio", "Baixo"] as const;
export type CriticidadeVisita = (typeof CRITICIDADES)[number];

export const STATUS_PENDENCIA = ["Em andamento", "Aguardando posição de entrega", "Pendente cliente", "Concluído"] as const;
export type StatusPendencia = (typeof STATUS_PENDENCIA)[number];

export const STATUS_RELATORIO = ["rascunho", "finalizado", "enviado"] as const;
export type StatusRelatorio = (typeof STATUS_RELATORIO)[number];

export type ParticipanteVisita = { nome: string; cargo: string };
export type DiagnosticoForm = { modulo: string; estagio: string; detalhamento: string };
export type PendenciaForm = {
  descricao: string;
  impacto: string;
  criticidade: string;
  responsavel: string;
  status: string;
  previsao: string;
};
export type PlanoForm = { acao: string; responsavel: string; prazo: string };

export type VisitaFormulario = {
  clienteId: string;
  projeto: string;
  data: string;
  chegada: string;
  saida: string;
  consultor: string;
  participantes: ParticipanteVisita[];
  objetivo: string;
  deliberacoes: string;
  diagnostico: DiagnosticoForm[];
  pendencias: PendenciaForm[];
  plano: PlanoForm[];
};

export type VisitaNormalizada = {
  clienteId: string;
  projeto: string;
  data: string;
  chegada: string | null;
  saida: string | null;
  duracao: string;
  consultor: string;
  participantes: ParticipanteVisita[];
  objetivo: string;
  deliberacoes: string;
  diagnostico: { modulo: ModuloVisita; estagio: EstagioVisita; detalhamento: string }[];
  pendencias: {
    codigo: string;
    descricao: string;
    impacto: string;
    criticidade: CriticidadeVisita;
    responsavel: string;
    status: StatusPendencia;
    previsao: string | null;
  }[];
  plano: PlanoForm[];
};

const UUID = /^[0-9a-f-]{36}$/i;
const HORA = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function formularioVisitaVazio(consultor: string, data: string): VisitaFormulario {
  return {
    clienteId: "",
    projeto: PROJETO_PADRAO,
    data,
    chegada: "",
    saida: "",
    consultor,
    participantes: [],
    objetivo: "",
    deliberacoes: "",
    diagnostico: [],
    pendencias: [],
    plano: [],
  };
}

export function hojeSaoPaulo(instante = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instante);
}

export function anoSaoPaulo(instante = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(instante));
}

export function emissaoSaoPaulo(instante: Date): string {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat("pt-BR", {
      timeZone: "America/Sao_Paulo",
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instante)
      .map((parte) => [parte.type, parte.value]),
  );
  return `${partes.day}/${partes.month}/${partes.year} ${partes.hour}:${partes.minute}`;
}

export function dataExtensoCurta(iso: string): string {
  const achado = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return achado ? `${achado[3]}/${achado[2]}/${achado[1]}` : iso;
}

export function horaCurta(valor: string | null | undefined): string {
  const achado = /^(\d{2}:\d{2})/.exec(valor ?? "");
  return achado ? achado[1] : "";
}

export function consultorDe(informado: string, logado: string): string {
  const nome = informado.trim();
  if (nome) return limitar(nome, "O consultor", 160);
  const sessao = logado.trim();
  if (sessao && sessao.toUpperCase() !== "AHR") return limitar(sessao, "O consultor", 160);
  return CONSULTOR_PADRAO;
}

export function duracaoCalculada(chegada: string, saida: string): string {
  const inicio = minutos(chegada, "A chegada");
  const fim = minutos(saida, "A saída");
  if (fim < inicio) throw new DomainError("A saída precisa ser depois da chegada.");
  if (fim === inicio) throw new DomainError("Informe horários de chegada e saída diferentes.");
  const diff = fim - inicio;
  const horas = Math.floor(diff / 60);
  const resto = diff % 60;
  return resto === 0 ? `${horas}h` : `${horas}h${String(resto).padStart(2, "0")}`;
}

export function mensagemDuracao(chegada: string, saida: string): string {
  if (!chegada || !saida) return "";
  try {
    duracaoCalculada(chegada, saida);
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "Horário inválido.";
  }
}

export function horarioTexto(chegada: string, saida: string, duracao: string): string {
  if (!chegada || !saida || !duracao) return "—";
  return `${chegada} às ${saida} (${duracao})`;
}

export function codigoVisita(ano: number, sequencia: number): string {
  return `VIS-${ano}-${String(sequencia).padStart(3, "0")}`;
}

export function proximaSequenciaVisita(codigos: string[], ano: number): number {
  const regra = new RegExp(`^VIS-${ano}-(\\d+)$`);
  let maximo = 0;
  for (const codigo of codigos) {
    const achado = regra.exec(codigo.trim());
    if (achado) maximo = Math.max(maximo, Number(achado[1]));
  }
  return maximo + 1;
}

export function codigoPendencia(indice: number): string {
  return `PEND-${String(indice).padStart(2, "0")}`;
}

export function impeditivasAbertas(pendencias: { criticidade: string; status: string }[]): number {
  return pendencias.filter((item) => item.criticidade === "Impeditivo / Crítico" && item.status !== "Concluído").length;
}

export function visitaEditavel(status: StatusRelatorio): boolean {
  return status === "rascunho" || status === "finalizado";
}

export function assertPodeEnviar(status: string): void {
  if (status === "finalizado") return;
  if (status === "rascunho") throw new DomainError("Finalize o relatório antes de enviar ao cliente.");
  if (status === "enviado") throw new DomainError("Este relatório já foi enviado ao cliente.");
  throw new DomainError("Status do relatório inválido.");
}

export function statusAoSalvar(atual: StatusRelatorio | null, finalizar: boolean): StatusRelatorio {
  if (atual === "enviado") throw new DomainError("Relatório enviado ao cliente não pode ser alterado.");
  if (finalizar || atual === "finalizado") return "finalizado";
  return "rascunho";
}

export function visitaConteudoVazio(form: VisitaFormulario): boolean {
  if (form.objetivo.trim() || form.deliberacoes.trim() || form.chegada || form.saida) return false;
  if (form.projeto.trim() && form.projeto.trim() !== PROJETO_PADRAO) return false;
  if (form.participantes.some((item) => item.nome.trim() || item.cargo.trim())) return false;
  return form.diagnostico.length === 0 && form.pendencias.length === 0 && form.plano.length === 0;
}

export function exibirExemplo(nova: boolean, form: VisitaFormulario): boolean {
  return nova && visitaConteudoVazio(form);
}

export function identificacaoUsuario(usuario: { nome: string; email: string }): string {
  const email = usuario.email.trim();
  const nome = usuario.nome.trim();
  const nomeReal = nome && nome.toUpperCase() !== "AHR" ? nome : "";
  if (nomeReal && email) return `${nomeReal} · ${email}`;
  if (email) return email;
  if (nomeReal) return nomeReal;
  return "Equipe AHR";
}

export function auditoriaTexto(acao: string, quem: string, quando: string): string {
  const hora = quando ? emissaoSaoPaulo(new Date(quando)) : "";
  if (quem && hora) return `${acao} por ${quem} em ${hora}.`;
  if (quem) return `${acao} por ${quem}.`;
  if (hora) return `${acao} em ${hora}.`;
  return "";
}

export function motivoEnvioSemEmail(mensagem: string): string | null {
  if (!/e-mail/i.test(mensagem)) return null;
  if (/inválido/i.test(mensagem)) {
    return "O e-mail do cliente está inválido. Corrija o cadastro da pessoa. O relatório continua como Finalizado.";
  }
  return "Este cliente não tem e-mail. Informe o e-mail da pessoa ou de um contato. O relatório continua como Finalizado.";
}

export function mensagemErroVisita(message: string, code = ""): string | null {
  const texto = `${code} ${message}`;
  const ausente = /schema cache|does not exist|could not find|42P01|42703|42883|PGRST/i.test(texto);
  if (!ausente) return null;
  if (/erp_proximo_codigo_visita|erp_visitas_codigos|finalizado_por|finalizado_em|enviado_por|enviado_em/i.test(texto)) {
    return MENSAGEM_SQL_CODIGO;
  }
  if (/erp_visitas_/i.test(texto)) return MENSAGEM_SQL_VISITA;
  return null;
}

export function clienteComNome(clientes: { id: string; nome: string }[], trecho: string): string {
  const alvo = trecho.trim().toLocaleLowerCase("pt-BR");
  if (!alvo) return "";
  return clientes.find((cliente) => cliente.nome.toLocaleLowerCase("pt-BR").includes(alvo))?.id ?? "";
}

export function precarregarModulos(atuais: DiagnosticoForm[]): DiagnosticoForm[] {
  const presentes = new Set(atuais.map((item) => item.modulo));
  const extras = MODULOS_PADRAO.filter((modulo) => !presentes.has(modulo)).map((modulo) => ({
    modulo,
    estagio: "Não Iniciado",
    detalhamento: "",
  }));
  return [...atuais, ...extras];
}

export function modulosRestantes(atuais: DiagnosticoForm[]): ModuloVisita[] {
  const presentes = new Set(atuais.map((item) => item.modulo));
  return MODULOS.filter((modulo) => modulo === "Outros" || !presentes.has(modulo));
}

export function exemploVisita(clienteId: string, consultor: string): VisitaFormulario {
  const responsavel = "Santiago (Desenvolvimento / ERP AHR)";
  return {
    clienteId,
    projeto: PROJETO_PADRAO,
    data: "2026-11-27",
    chegada: "09:15",
    saida: "11:45",
    consultor,
    participantes: [
      { nome: "Sr. Junior", cargo: "" },
      { nome: "Sr. Ismar", cargo: "" },
    ],
    objetivo:
      "Alinhar a implantação do ERP AHR na Andorra Metais, com as regras de estoque e as pendências de desenvolvimento.",
    deliberacoes:
      "Ficou acordado o espelhamento da Filial 00 SEFAZ para a Filial 01 Físico e o controle de Preço Médio de Compra. As pendências de desenvolvimento seguem com Santiago.",
    diagnostico: [
      {
        modulo: "Cadastros Base",
        estagio: "Em Revisão / Validação",
        detalhamento: "Filial 00 SEFAZ e Filial 01 Físico conferidas no cadastro.",
      },
      {
        modulo: "Estoque",
        estagio: "Parcial (Bloqueado)",
        detalhamento:
          "Espelhamento da Filial 00 SEFAZ para a Filial 01 Físico. Controle de Preço Médio de Compra. A metragem do alumínio diferente de 6.000 mm ainda não entra no estoque.",
      },
      { modulo: "Vendas e Orçamentos", estagio: "Levantamento de Requisitos", detalhamento: "" },
      {
        modulo: "Faturamento / Fiscal",
        estagio: "Parcial (Bloqueado)",
        detalhamento: "Notas de saída no Lucro Real ainda sem regra fechada.",
      },
      { modulo: "Financeiro (CP / CR)", estagio: "Não Iniciado", detalhamento: "" },
    ],
    pendencias: [
      pendenciaExemplo("Cálculo da chapa", "O custo e o preço da chapa não fecham sem o cálculo.", responsavel),
      pendenciaExemplo("Notas de saída no Lucro Real", "A saída fiscal no Lucro Real não pode ser emitida.", responsavel),
      pendenciaExemplo(
        "Metragem do alumínio diferente de 6.000 mm",
        "O estoque não reflete barras de alumínio com metragem diferente de 6.000 mm.",
        responsavel,
      ),
    ],
    plano: [
      { acao: "Espelhamento da Filial 00 SEFAZ para a Filial 01 Físico", responsavel, prazo: "Em andamento" },
      { acao: "Controle de Preço Médio de Compra", responsavel, prazo: "Em andamento" },
      { acao: "Cálculo da chapa", responsavel, prazo: "Em andamento" },
      { acao: "Notas de saída no Lucro Real", responsavel, prazo: "Em andamento" },
      { acao: "Metragem do alumínio diferente de 6.000 mm", responsavel, prazo: "Em andamento" },
    ],
  };
}

export function duplicarVisita(origem: {
  clienteId: string;
  projeto: string;
  diagnostico: DiagnosticoForm[];
  pendencias: PendenciaForm[];
  plano: PlanoForm[];
}, hoje: string, consultor: string): VisitaFormulario {
  return {
    clienteId: origem.clienteId,
    projeto: origem.projeto.trim() || PROJETO_PADRAO,
    data: hoje,
    chegada: "",
    saida: "",
    consultor,
    participantes: [],
    objetivo: "",
    deliberacoes: "",
    diagnostico: origem.diagnostico.map((item) => ({ ...item })),
    pendencias: origem.pendencias.map((item) => ({ ...item })),
    plano: origem.plano.map((item) => ({ ...item })),
  };
}

export function validarVisita(form: VisitaFormulario, opcoes: { exigente: boolean; consultorLogado: string }): VisitaNormalizada {
  if (!UUID.test(form.clienteId)) throw new DomainError("Escolha o cliente.");
  const data = dataDe(form.data);
  const horarios = horariosDe(form.chegada, form.saida, opcoes.exigente);
  const projeto = form.projeto.trim() || PROJETO_PADRAO;
  limitar(projeto, "O projeto", 180);
  const objetivo = opcoes.exigente
    ? obrigatorio(form.objetivo, "o objetivo da visita", 8000)
    : opcional(form.objetivo, "O objetivo", 8000);
  return {
    clienteId: form.clienteId,
    projeto,
    data,
    chegada: horarios.chegada,
    saida: horarios.saida,
    duracao: horarios.duracao,
    consultor: consultorDe(form.consultor, opcoes.consultorLogado),
    participantes: participantesDe(form.participantes),
    objetivo,
    deliberacoes: opcional(form.deliberacoes, "As deliberações", 8000),
    diagnostico: diagnosticoDe(form.diagnostico),
    pendencias: pendenciasDe(form.pendencias),
    plano: planoDe(form.plano),
  };
}

export function participantesTexto(lista: ParticipanteVisita[]): string {
  if (!lista.length) return "—";
  return lista.map((item) => (item.cargo.trim() ? `${item.nome} (${item.cargo})` : item.nome)).join("; ");
}

export function emailRelatorioVisita(codigo: string, cliente: string, data: string): { assunto: string; texto: string } {
  return {
    assunto: `Relatório de visita técnica ${codigo} — ${cliente}`,
    texto: `Olá,\n\nSegue o relatório de visita técnica e implantação ${codigo}, da visita de ${dataExtensoCurta(data)} — ${cliente}.\n\nO PDF está em anexo.\n\nAHR Brasil — Consultoria de TI e Processos\n+55 (11) 92149-0919`,
  };
}

export function filtrarVisitas<T extends { clienteId: string; data: string; consultor: string; status: string }>(
  itens: T[],
  filtro: { clienteId: string; data: string; consultor: string; status: string },
): T[] {
  return itens.filter((item) => {
    if (filtro.clienteId && filtro.clienteId !== "todos" && item.clienteId !== filtro.clienteId) return false;
    if (filtro.data && item.data.slice(0, 10) !== filtro.data) return false;
    if (filtro.consultor && filtro.consultor !== "todos" && item.consultor !== filtro.consultor) return false;
    if (filtro.status && filtro.status !== "todos" && item.status !== filtro.status) return false;
    return true;
  });
}

export function consultoresDistintos(itens: { consultor: string }[]): string[] {
  return [...new Set(itens.map((item) => item.consultor.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export function participantesDeJson(valor: unknown): ParticipanteVisita[] {
  if (!Array.isArray(valor)) return [];
  return valor.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const nome = typeof (item as { nome?: unknown }).nome === "string" ? (item as { nome: string }).nome : "";
    const cargo = typeof (item as { cargo?: unknown }).cargo === "string" ? (item as { cargo: string }).cargo : "";
    if (!nome.trim() && !cargo.trim()) return [];
    return [{ nome, cargo }];
  });
}

function pendenciaExemplo(descricao: string, impacto: string, responsavel: string): PendenciaForm {
  return { descricao, impacto, criticidade: "Impeditivo / Crítico", responsavel, status: "Em andamento", previsao: "" };
}

function minutos(valor: string, rotulo: string): number {
  const achado = HORA.exec(valor.trim());
  if (!achado) throw new DomainError(`${rotulo} precisa estar no formato HH:MM.`);
  return Number(achado[1]) * 60 + Number(achado[2]);
}

function horariosDe(chegada: string, saida: string, exigente: boolean): { chegada: string | null; saida: string | null; duracao: string } {
  const inicio = chegada.trim();
  const fim = saida.trim();
  if (!inicio && !fim) {
    if (exigente) throw new DomainError("Informe a chegada e a saída.");
    return { chegada: null, saida: null, duracao: "" };
  }
  if (!inicio || !fim) throw new DomainError("Informe a chegada e a saída.");
  return { chegada: inicio, saida: fim, duracao: duracaoCalculada(inicio, fim) };
}

function dataDe(valor: string, rotulo = "data da visita"): string {
  const texto = valor.trim();
  if (!texto) throw new DomainError(`Informe a ${rotulo}.`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) throw new DomainError(`A ${rotulo} é inválida.`);
  const [ano, mes, dia] = texto.split("-").map(Number);
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  if (data.getUTCFullYear() !== ano || data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== dia) {
    throw new DomainError(`A ${rotulo} é inválida.`);
  }
  return texto;
}

function limitar(valor: string, rotulo: string, maximo: number): string {
  if (valor.length > maximo) throw new DomainError(`${rotulo} passou de ${maximo} caracteres.`);
  return valor;
}

function obrigatorio(valor: string, rotulo: string, maximo: number): string {
  const texto = valor.trim();
  if (!texto) throw new DomainError(`Informe ${rotulo}.`);
  return limitar(texto, rotulo.charAt(0).toUpperCase() + rotulo.slice(1), maximo);
}

function opcional(valor: string, rotulo: string, maximo: number): string {
  return limitar(valor.trim(), rotulo, maximo);
}

function escolha<T extends string>(valor: string, lista: readonly T[], rotulo: string): T {
  const achado = lista.find((item) => item === valor.trim());
  if (!achado) throw new DomainError(`${rotulo} inválido.`);
  return achado;
}

function participantesDe(lista: ParticipanteVisita[]): ParticipanteVisita[] {
  if (lista.length > 40) throw new DomainError("A visita tem participantes demais.");
  const saida: ParticipanteVisita[] = [];
  for (const item of lista) {
    const nome = item.nome.trim();
    const cargo = item.cargo.trim();
    if (!nome && !cargo) continue;
    if (!nome) throw new DomainError("Informe o nome do participante.");
    saida.push({ nome: limitar(nome, "O participante", 120), cargo: limitar(cargo, "O cargo", 120) });
  }
  return saida;
}

function diagnosticoDe(lista: DiagnosticoForm[]): VisitaNormalizada["diagnostico"] {
  if (lista.length > 30) throw new DomainError("O diagnóstico tem módulos demais.");
  return lista.map((item) => ({
    modulo: escolha(item.modulo, MODULOS, "Módulo"),
    estagio: escolha(item.estagio, ESTAGIOS, "Estágio"),
    detalhamento: opcional(item.detalhamento, "O detalhamento", 8000),
  }));
}

function pendenciasDe(lista: PendenciaForm[]): VisitaNormalizada["pendencias"] {
  if (lista.length > 50) throw new DomainError("A visita tem pendências demais.");
  const saida: VisitaNormalizada["pendencias"] = [];
  for (const item of lista) {
    const descricao = item.descricao.trim();
    const impacto = item.impacto.trim();
    const responsavel = item.responsavel.trim();
    const previsao = item.previsao.trim();
    if (!descricao && !impacto && !responsavel && !previsao) continue;
    saida.push({
      codigo: codigoPendencia(saida.length + 1),
      descricao: obrigatorio(descricao, "a pendência", 4000),
      impacto: obrigatorio(impacto, "o impacto operacional", 4000),
      criticidade: escolha(item.criticidade, CRITICIDADES, "Criticidade"),
      responsavel: obrigatorio(responsavel, "o responsável técnico", 160),
      status: escolha(item.status, STATUS_PENDENCIA, "Status da pendência"),
      previsao: previsao ? dataDe(previsao, "previsão de entrega") : null,
    });
  }
  return saida;
}

function planoDe(lista: PlanoForm[]): PlanoForm[] {
  if (lista.length > 50) throw new DomainError("O plano de ação tem linhas demais.");
  const saida: PlanoForm[] = [];
  for (const item of lista) {
    const acao = item.acao.trim();
    const responsavel = item.responsavel.trim();
    const prazo = item.prazo.trim();
    if (!acao && !responsavel && !prazo) continue;
    saida.push({
      acao: obrigatorio(acao, "a ação", 500),
      responsavel: obrigatorio(responsavel, "o responsável da ação", 160),
      prazo: obrigatorio(prazo, "o status ou prazo", 160),
    });
  }
  return saida;
}
