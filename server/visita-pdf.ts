import {
  dataExtensoCurta,
  horarioTexto,
  participantesTexto,
  type VisitaNormalizada,
} from "../src/services/erp/visita.ts";

export type VisitaPdf = {
  codigo: string;
  cliente: string;
  projeto: string;
  data: string;
  chegada: string;
  saida: string;
  duracao: string;
  consultor: string;
  participantes: VisitaNormalizada["participantes"];
  objetivo: string;
  deliberacoes: string;
  diagnostico: { modulo: string; estagio: string; detalhamento: string }[];
  pendencias: { codigo: string; descricao: string; impacto: string; responsavel: string; status: string; previsao: string | null }[];
  plano: { acao: string; responsavel: string; prazo: string }[];
};

type Cor = [number, number, number];
type Op =
  | { t: "texto"; x: number; y: number; fonte: "F1" | "F2"; tamanho: number; valor: string; cor: Cor }
  | { t: "ret"; x: number; y: number; w: number; h: number; cor: Cor }
  | { t: "linha"; x1: number; y1: number; x2: number; y2: number; cor: Cor };

const AZUL: Cor = [0, 0.2, 0.4];
const TEAL: Cor = [0, 0.659, 0.588];
const CINZA: Cor = [0.93, 0.94, 0.95];
const ZEBRADO: Cor = [0.97, 0.98, 0.98];
const PRETO: Cor = [0.12, 0.14, 0.18];
const MUDO: Cor = [0.28, 0.32, 0.38];
const BRANCO: Cor = [1, 1, 1];

const ESQ = 36;
const DIR = 559;
const LARGURA = DIR - ESQ;
const INICIO = 748;
const RODAPE = 46;

export function pdfVisita(dados: VisitaPdf, emissao: string): Buffer {
  const paginas: Op[][] = [[]];
  let y = INICIO;

  const atual = () => paginas[paginas.length - 1];
  const nova = () => {
    paginas.push([]);
    y = INICIO;
  };
  const garantir = (altura: number) => {
    if (y - altura < RODAPE && y < INICIO - 1) nova();
  };
  const por = (op: Op) => {
    if (op.t === "texto" && (op.y < 18 || op.y > 830)) throw new Error("Texto fora da página.");
    atual().push(op);
  };

  const secao = (titulo: string) => {
    garantir(28);
    y -= 16;
    por({ t: "texto", x: ESQ, y: y - 11, fonte: "F1", tamanho: 11, valor: titulo, cor: AZUL });
    por({ t: "linha", x1: ESQ, y1: y - 16, x2: DIR, y2: y - 16, cor: TEAL });
    y -= 24;
  };
  const campo = (rotulo: string, valor: string) => {
    const linhas = quebrar(valor || "—", limite(9, LARGURA, false));
    garantir(26);
    por({ t: "texto", x: ESQ, y: y - 8, fonte: "F1", tamanho: 8, valor: rotulo, cor: MUDO });
    y -= 12;
    for (const linha of linhas) {
      if (y - 12 < RODAPE) nova();
      por({ t: "texto", x: ESQ, y: y - 9, fonte: "F2", tamanho: 9, valor: linha, cor: PRETO });
      y -= 12;
    }
    y -= 4;
  };
  const tabela = (colunas: { titulo: string; largura: number }[], linhas: string[][]) => {
    const desenharCabeca = () => {
      garantir(18);
      por({ t: "ret", x: ESQ, y: y - 16, w: LARGURA, h: 16, cor: CINZA });
      let x = ESQ;
      for (const coluna of colunas) {
        por({ t: "texto", x: x + 3, y: y - 11, fonte: "F1", tamanho: 7, valor: coluna.titulo, cor: AZUL });
        x += coluna.largura;
      }
      y -= 16;
    };
    desenharCabeca();
    if (!linhas.length) {
      garantir(16);
      por({ t: "texto", x: ESQ + 3, y: y - 11, fonte: "F2", tamanho: 8, valor: "—", cor: PRETO });
      y -= 16;
      return;
    }
    const maximoLinhas = Math.max(4, Math.floor((INICIO - RODAPE - 24) / 10));
    linhas.forEach((linha, indice) => {
      const embrulhos = linha.map((celula, coluna) => quebrar(celula || "—", limite(8, colunas[coluna].largura - 6, false)));
      const fatias = fatiarLinhas(embrulhos, maximoLinhas);
      fatias.forEach((fatia, parte) => {
        const altura = Math.max(...fatia.map((item) => Math.max(item.length, 1))) * 10 + 6;
        if (y - altura < RODAPE && y < INICIO - 1) {
          nova();
          desenharCabeca();
        }
        if (indice % 2 === 1) por({ t: "ret", x: ESQ, y: y - altura, w: LARGURA, h: altura, cor: ZEBRADO });
        let x = ESQ;
        fatia.forEach((item, coluna) => {
          item.forEach((trecho, linhaTexto) => {
            por({ t: "texto", x: x + 3, y: y - 11 - linhaTexto * 10, fonte: "F2", tamanho: 8, valor: trecho, cor: PRETO });
          });
          x += colunas[coluna].largura;
        });
        if (parte === fatias.length - 1) por({ t: "linha", x1: ESQ, y1: y - altura, x2: DIR, y2: y - altura, cor: [0.86, 0.88, 0.9] });
        y -= altura;
      });
    });
    y -= 6;
  };

  secao("1. Identificação");
  campo("Código", dados.codigo);
  campo("Cliente", dados.cliente || "—");
  campo("Sistema", dados.projeto || "—");
  campo("Data", dataExtensoCurta(dados.data));
  campo("Horário", horarioTexto(dados.chegada, dados.saida, dados.duracao));
  campo("Consultor", dados.consultor);
  campo("Participantes", participantesTexto(dados.participantes));
  campo("Objetivo", dados.objetivo || "—");

  secao("2. Diagnóstico");
  tabela(
    [
      { titulo: "Módulo / Área", largura: 150 },
      { titulo: "Estágio Atual", largura: 130 },
      { titulo: "Detalhamento Técnico e Regras Levantadas", largura: LARGURA - 280 },
    ],
    dados.diagnostico.map((item) => [item.modulo, item.estagio, item.detalhamento || "—"]),
  );

  secao("3. Pendências");
  tabela(
    [
      { titulo: "ID", largura: 52 },
      { titulo: "Pendência / Requisito Técnico", largura: 140 },
      { titulo: "Impacto Operacional", largura: 145 },
      { titulo: "Responsável Técnico", largura: 100 },
      { titulo: "Status Atual", largura: LARGURA - 437 },
    ],
    dados.pendencias.map((item) => [
      item.codigo,
      item.descricao,
      item.impacto,
      item.responsavel,
      item.previsao ? `${item.status} (prev. ${dataExtensoCurta(item.previsao)})` : item.status,
    ]),
  );

  secao("4. Deliberações gerais");
  campo("Acordos", dados.deliberacoes || "—");
  secao("Plano de ação");
  tabela(
    [
      { titulo: "Ação / Entrega", largura: 200 },
      { titulo: "Responsável", largura: 210 },
      { titulo: "Status / Prazo", largura: LARGURA - 410 },
    ],
    dados.plano.map((item) => [item.acao, item.responsavel, item.prazo]),
  );

  garantir(70);
  y -= 8;
  por({ t: "texto", x: ESQ, y: y - 10, fonte: "F1", tamanho: 8, valor: "Aceite do responsável do cliente", cor: MUDO });
  por({ t: "linha", x1: ESQ, y1: y - 28, x2: ESQ + 220, y2: y - 28, cor: PRETO });
  por({ t: "texto", x: ESQ + 250, y: y - 10, fonte: "F1", tamanho: 8, valor: "Aceite do consultor AHR Brasil", cor: MUDO });
  por({ t: "linha", x1: ESQ + 250, y1: y - 28, x2: DIR, y2: y - 28, cor: PRETO });

  return montar(paginas, emissao);
}

function montar(paginas: Op[][], emissao: string): Buffer {
  const fontes = [
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  const total = paginas.length;
  const conteudos = paginas.map((ops, indice) => comandos(ops, indice + 1, total, emissao));
  const objetos = ["", "", ...fontes];
  const kids: string[] = [];
  conteudos.forEach((conteudo) => {
    const pagina = objetos.length + 1;
    const fluxo = objetos.length + 2;
    kids.push(`${pagina} 0 R`);
    objetos.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${fluxo} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`,
    );
    objetos.push(`<< /Length ${Buffer.byteLength(conteudo, "latin1")} >>\nstream\n${conteudo}\nendstream`);
  });
  objetos[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objetos[1] = `<< /Type /Pages /Count ${total} /Kids [${kids.join(" ")}] >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objetos.forEach((objeto, indice) => {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, "latin1");
}

function comandos(ops: Op[], pagina: number, total: number, emissao: string): string {
  const c: string[] = [];
  faixa(c, 0, 772, 595, 70, AZUL);
  faixa(c, 0, 768, 595, 4, TEAL);
  texto(c, ESQ, 820, "F1", 11, "RELATÓRIO DE VISITA TÉCNICA E IMPLANTAÇÃO — ERP AHR", BRANCO);
  texto(c, ESQ, 804, "F2", 9, "AHR Brasil — Consultoria de TI e Processos", BRANCO);
  texto(c, ESQ, 788, "F2", 8, "+55 (11) 92149-0919 | suportesistemasrh@ahrbrasil.com.br | suporte.ahrbrasil.com.br", BRANCO);
  for (const op of ops) {
    if (op.t === "ret") faixa(c, op.x, op.y, op.w, op.h, op.cor);
    else if (op.t === "linha") linha(c, op.x1, op.y1, op.x2, op.y2, op.cor);
    else texto(c, op.x, op.y, op.fonte, op.tamanho, op.valor, op.cor);
  }
  linha(c, ESQ, 36, DIR, 36, [0.8, 0.82, 0.85]);
  texto(c, ESQ, 24, "F2", 8, `Emitido em ${emissao}`, MUDO);
  const rodape = `Página ${pagina} de ${total}`;
  texto(c, DIR - rodape.length * 4.2, 24, "F2", 8, rodape, MUDO);
  return c.join("\n");
}

function faixa(c: string[], x: number, y: number, w: number, h: number, cor: Cor): void {
  c.push(`${num(cor[0])} ${num(cor[1])} ${num(cor[2])} rg`, `${num(x)} ${num(y)} ${num(w)} ${num(h)} re`, "f");
}

function linha(c: string[], x1: number, y1: number, x2: number, y2: number, cor: Cor): void {
  c.push(`${num(cor[0])} ${num(cor[1])} ${num(cor[2])} RG`, "0.6 w", `${num(x1)} ${num(y1)} m`, `${num(x2)} ${num(y2)} l`, "S");
}

function texto(c: string[], x: number, y: number, fonte: string, tamanho: number, valor: string, cor: Cor): void {
  c.push(`${num(cor[0])} ${num(cor[1])} ${num(cor[2])} rg`, "BT", `/${fonte} ${tamanho} Tf`, `${num(x)} ${num(y)} Td`, `${literalPdf(valor)} Tj`, "ET");
}

function limite(tamanho: number, largura: number, negrito: boolean): number {
  return Math.max(8, Math.floor(largura / (tamanho * (negrito ? 0.58 : 0.56))));
}

function quebrar(valor: string, maximo: number): string[] {
  const palavras = valor.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!palavras.length) return ["—"];
  const linhas: string[] = [];
  let atual = "";
  for (const palavra of palavras) {
    const pedacos = palavra.length > maximo ? fatiar(palavra, maximo) : [palavra];
    for (const pedaco of pedacos) {
      const proxima = atual ? `${atual} ${pedaco}` : pedaco;
      if (proxima.length > maximo && atual) {
        linhas.push(atual);
        atual = pedaco;
      } else atual = proxima;
    }
  }
  if (atual) linhas.push(atual);
  return linhas;
}

function fatiarLinhas(colunas: string[][], maximo: number): string[][][] {
  const maior = Math.max(...colunas.map((coluna) => coluna.length));
  const fatias: string[][][] = [];
  for (let inicio = 0; inicio < maior; inicio += maximo) {
    fatias.push(colunas.map((coluna) => coluna.slice(inicio, inicio + maximo)));
  }
  return fatias.length ? fatias : [colunas];
}

function fatiar(palavra: string, maximo: number): string[] {
  const saida: string[] = [];
  for (let i = 0; i < palavra.length; i += maximo) saida.push(palavra.slice(i, i + maximo));
  return saida;
}

function num(valor: number): string {
  return Number(valor.toFixed(2)).toString();
}

function literalPdf(valor: string): string {
  let saida = "";
  for (const caractere of valor) {
    const byte = byteWinAnsi(caractere);
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) saida += `\\${String.fromCharCode(byte)}`;
    else if (byte < 32 || byte > 126) saida += `\\${byte.toString(8).padStart(3, "0")}`;
    else saida += String.fromCharCode(byte);
  }
  return `(${saida})`;
}

function byteWinAnsi(caractere: string): number {
  const codigo = caractere.codePointAt(0) ?? 0x3f;
  if (codigo === 0x20ac) return 0x80;
  if (codigo >= 32 && codigo <= 126) return codigo;
  if (codigo >= 160 && codigo <= 255) return codigo;
  if (codigo === 0x2026) return 0x85;
  if (codigo === 0x2014) return 0x97;
  if (codigo === 0x2013) return 0x96;
  return 0x3f;
}
