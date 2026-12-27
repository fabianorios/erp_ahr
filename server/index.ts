import { createServer } from "node:http";
import { createClient } from "@supabase/supabase-js";
import { DomainError } from "../src/services/erp/domain.ts";
import { executarAssinatura, executarAssinaturaPublica, propostaIdDaAssinatura } from "./assinaturas.ts";
import { lerPdfDoTitulo, lerPdfNfseDoTitulo, situacaoKit, tratarAvisoCora } from "./boleto-cora.ts";
import { lerAvisoWebhook } from "../src/services/erp/cora.ts";
import { executarGravacao } from "./gravacoes.ts";
import { gerarPdfDaProposta } from "./proposta-pdf.ts";
import { executarVisita, gerarPdfDaVisita } from "./visitas.ts";
import { iniciarReenvioPortal, tratarPortalConsultas } from "./portal-consultas.ts";
import { tratarPortalGlobal } from "./portal-global.ts";
import { criarCobrancaPortal } from "./portal-cobranca.ts";
import { podeConfigurarPortal } from "../src/services/erp/portal-consultas.ts";

const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
const anon = process.env.VITE_SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const port = Number(process.env.PORT || 3001);
const papeis = ["admin", "consultor", "editor", "beta_tester"] as const;

if (!url || !anon || !service) {
  console.error("Defina VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY e SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}

const publico = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
const admin = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
const cobrancaPortal = criarCobrancaPortal(admin);

function lerCorpoBruto(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    let tamanho = 0;
    req.on("data", (chunk: Buffer) => {
      tamanho += chunk.length;
      if (tamanho > 256_000) {
        reject(new Error("grande"));
        req.destroy();
        return;
      }
      partes.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(partes).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: import("node:http").ServerResponse, status: number, corpo: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(corpo));
}

async function papelDe(token: string, criarPrimeiro = false, permitirFinanceiro = false): Promise<{ status: number; papel?: string; message?: string; email?: string; nome?: string; portalConsultas?: boolean }> {
  if (!token) return { status: 401, message: "Entre de novo." };
  const { data: usuario, error } = await publico.auth.getUser(token);
  if (error || !usuario.user) return { status: 401, message: "Sessão inválida." };
  const userId = usuario.user.id;
  const meta = usuario.user.user_metadata as Record<string, unknown> | undefined;
  const bruto = typeof meta?.full_name === "string" ? meta.full_name : typeof meta?.name === "string" ? meta.name : "";
  const nome = bruto.trim() || "AHR";
  const email = usuario.user.email ?? "";
  const { data: meus, error: erroMeus } = await admin.from("user_roles").select("role").eq("user_id", userId);
  if (erroMeus) return { status: 500, message: "Não foi possível ler os papéis." };
  const roles = (meus ?? []).map((row) => String(row.role));
  const papel = roles.find((role) => (papeis as readonly string[]).includes(role));
  if (papel) return { status: 200, papel, email, nome, portalConsultas: podeConfigurarPortal(roles) };
  if (permitirFinanceiro && roles.includes("financeiro")) return { status: 200, papel: "financeiro", email, nome, portalConsultas: true };
  if (!criarPrimeiro) return { status: 403, message: "Peça a um admin para incluir seu usuário em user_roles." };
  const { count, error: erroConta } = await admin.from("user_roles").select("user_id", { count: "exact", head: true });
  if (erroConta) return { status: 500, message: "Não foi possível ler os papéis." };
  if ((count ?? 0) > 0) return { status: 403, message: "Peça a um admin para incluir seu usuário em user_roles." };
  const { error: erroInsert } = await admin.from("user_roles").insert({ user_id: userId, role: "admin" });
  if (erroInsert) return { status: 500, message: "Não foi possível gravar o papel admin." };
  return { status: 200, papel: "admin", email, nome };
}

function ipDe(req: import("node:http").IncomingMessage): string {
  const encaminhado = req.headers["x-forwarded-for"];
  const bruto = Array.isArray(encaminhado) ? encaminhado[0] : encaminhado ?? "";
  const primeiro = bruto.split(",")[0]?.trim();
  return (primeiro || req.socket.remoteAddress || "").slice(0, 80);
}

function tokenDe(req: import("node:http").IncomingMessage): string {
  const header = req.headers.authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice(7) : "";
}

function lerCorpo(req: import("node:http").IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    let tamanho = 0;
    req.on("data", (chunk: Buffer) => {
      tamanho += chunk.length;
      if (tamanho > 4_000_000) {
        reject(new Error("grande"));
        req.destroy();
        return;
      }
      partes.push(chunk);
    });
    req.on("end", () => {
      const texto = Buffer.concat(partes).toString("utf8");
      if (!texto) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(texto));
      } catch {
        reject(new Error("json"));
      }
    });
    req.on("error", reject);
  });
}

async function gravar(token: string, acao: string, corpo: unknown): Promise<{ status: number; corpo: unknown }> {
  const acesso = await papelDe(token, false, acao === "cliente.listar");
  if (!acesso.papel) return { status: acesso.status, corpo: { message: acesso.message ?? "Sem papel de equipe." } };
  try {
    if (acao.startsWith("assinatura.")) {
      const resultado = await executarAssinatura(admin, acao, corpo, { email: acesso.email ?? "", nome: acesso.nome ?? "AHR" });
      return { status: 200, corpo: resultado };
    }
    if (acao.startsWith("visita.")) {
      const resultado = await executarVisita(admin, acao, corpo, { nome: acesso.nome ?? "", email: acesso.email ?? "" });
      return { status: 200, corpo: resultado };
    }
    const resultado = await executarGravacao(admin, acao, corpo);
    return { status: 200, corpo: resultado };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Não foi possível gravar.";
    return { status: error instanceof DomainError ? 400 : 500, corpo: { message } };
  }
}

const server = createServer((req, res) => {
  void (async () => {
    const url = req.url ?? "";
    const caminho = url.split("?")[0];
    if (req.method === "POST" && caminho === "/api/cora/webhook") {
      const aviso = lerAvisoWebhook(req.headers);
      req.resume();
      json(res, 200, { success: true });
      if (aviso) {
        void cobrancaPortal.avisoCora(aviso.faturaId).then((tratado) => {
          if (!tratado) return tratarAvisoCora(admin, aviso);
        }).catch((error) => {
          const message = error instanceof Error ? error.message : "falha";
          console.error(`Webhook Cora ${aviso.evento} ${aviso.faturaId}: ${message.replace(/\s+/g, " ").slice(0, 180)}`);
        });
      }
      return;
    }
    const pdfAssinatura = /^\/api\/assinar\/([A-Za-z0-9_-]{20,128})\/pdf$/.exec(caminho);
    if (req.method === "GET" && pdfAssinatura) {
      try {
        const propostaId = await propostaIdDaAssinatura(admin, pdfAssinatura[1]);
        const gerado = await gerarPdfDaProposta(admin, propostaId);
        if (!gerado.pdf) {
          json(res, gerado.status, { message: gerado.message ?? "Não foi possível gerar o PDF." });
          return;
        }
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-disposition": `inline; filename="${gerado.nome ?? "proposta.pdf"}"`,
          "cache-control": "no-store",
        });
        res.end(gerado.pdf);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível abrir o PDF.";
        json(res, error instanceof DomainError ? 400 : 500, { message });
      }
      return;
    }
    if (req.method === "POST" && url === "/api/assinar") {
      let corpo: unknown = {};
      try {
        corpo = await lerCorpo(req);
      } catch {
        json(res, 400, { message: "Dados inválidos." });
        return;
      }
      try {
        json(res, 200, await executarAssinaturaPublica(admin, corpo, ipDe(req)));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível continuar.";
        json(res, error instanceof DomainError ? 400 : 500, { message });
      }
      return;
    }
    if (req.method === "POST" && (url === "/api/clientes" || url === "/api/erp")) {
      let corpo: unknown = {};
      try {
        corpo = await lerCorpo(req);
      } catch {
        json(res, 400, { message: "Dados inválidos." });
        return;
      }
      const pedido = corpo && typeof corpo === "object" ? (corpo as { acao?: unknown; dados?: unknown }) : {};
      const acao = url === "/api/clientes" ? "cliente.salvar" : typeof pedido.acao === "string" ? pedido.acao : "";
      const dados = url === "/api/clientes" ? corpo : pedido.dados;
      const gravado = await gravar(tokenDe(req), acao, dados);
      json(res, gravado.status, gravado.corpo);
      return;
    }
    if (caminho === "/api/integracoes/portal/eventos") {
      if (req.method !== "POST") {
        json(res, 405, { message: "Método não permitido." });
        return;
      }
      let bruto: string;
      try {
        bruto = await lerCorpoBruto(req);
      } catch {
        json(res, 400, { message: "Dados inválidos." });
        return;
      }
      const resultado = await cobrancaPortal.receber(bruto, req.headers["x-integracao-timestamp"], req.headers["x-integracao-assinatura"]);
      res.setHeader("cache-control", "no-store");
      json(res, resultado.status, resultado.corpo);
      return;
    }
    if (caminho === "/api/portal-consultas/global") {
      const resultado = await tratarPortalGlobal(publico, admin, tokenDe(req), req.method ?? "", () => lerCorpo(req));
      res.setHeader("cache-control", "no-store");
      json(res, resultado.status, resultado.corpo);
      return;
    }
    if (caminho === "/api/portal-consultas/global/cobrancas") {
      const resultado = await cobrancaPortal.tratar(
        publico, tokenDe(req), req.method ?? "", "global",
        new URL(url, "http://localhost"), () => lerCorpo(req),
      );
      res.setHeader("cache-control", "no-store");
      json(res, resultado.status, resultado.corpo);
      return;
    }
    const cobrancas = /^\/api\/clientes\/([^/]+)\/portal-cobrancas$/.exec(caminho);
    if (cobrancas) {
      const resultado = await cobrancaPortal.tratar(
        publico, tokenDe(req), req.method ?? "", cobrancas[1],
        new URL(url, "http://localhost"), () => lerCorpo(req),
      );
      res.setHeader("cache-control", "no-store");
      json(res, resultado.status, resultado.corpo);
      return;
    }
    const portal = /^\/api\/clientes\/([^/]+)\/portal-consultas$/.exec(caminho);
    if (portal) {
      const resultado = await tratarPortalConsultas(publico, admin, tokenDe(req), req.method ?? "", portal[1]);
      res.setHeader("cache-control", "no-store");
      json(res, resultado.status, resultado.corpo);
      return;
    }
    if (req.method === "POST" && url === "/api/acesso") {
      const acesso = await papelDe(tokenDe(req), true, true);
      if (acesso.papel) json(res, 200, { papel: acesso.papel, nome: acesso.nome ?? "", portalConsultas: acesso.portalConsultas === true });
      else json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
      return;
    }
    const kit = /^\/api\/titulos\/([0-9a-f-]{32,36})\/kit\/?$/i.exec(caminho);
    if (req.method === "GET" && kit) {
      const acesso = await papelDe(tokenDe(req));
      if (!acesso.papel) {
        json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
        return;
      }
      try {
        json(res, 200, await situacaoKit(admin, kit[1]));
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível ver o kit.";
        json(res, error instanceof DomainError ? 400 : 500, { message });
      }
      return;
    }
    const pdfNfse = /^\/api\/titulos\/([0-9a-f-]{36})\/nfse\.pdf$/i.exec(caminho);
    if (req.method === "GET" && pdfNfse) {
      const acesso = await papelDe(tokenDe(req));
      if (!acesso.papel) {
        json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
        return;
      }
      try {
        const arquivo = await lerPdfNfseDoTitulo(admin, pdfNfse[1]);
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-disposition": "inline; filename=\"nfse.pdf\"",
          "cache-control": "no-store",
        });
        res.end(arquivo);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível abrir o PDF.";
        json(res, error instanceof DomainError ? 404 : 500, { message });
      }
      return;
    }
    const pdfBoleto = /^\/api\/titulos\/([0-9a-f-]{36})\/boleto\.pdf$/i.exec(caminho);
    if (req.method === "GET" && pdfBoleto) {
      const acesso = await papelDe(tokenDe(req));
      if (!acesso.papel) {
        json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
        return;
      }
      try {
        const arquivo = await lerPdfDoTitulo(admin, pdfBoleto[1]);
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-disposition": "inline; filename=\"boleto.pdf\"",
          "cache-control": "no-store",
        });
        res.end(arquivo);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível abrir o PDF.";
        json(res, error instanceof DomainError ? 404 : 500, { message });
      }
      return;
    }
    const pdfVisita = /^\/api\/visitas\/([0-9a-f-]{36})\/pdf$/i.exec(url);
    if (req.method === "POST" && pdfVisita) {
      const acesso = await papelDe(tokenDe(req));
      if (!acesso.papel) {
        json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
        return;
      }
      try {
        const gerado = await gerarPdfDaVisita(admin, pdfVisita[1]);
        res.writeHead(200, {
          "content-type": "application/pdf",
          "content-disposition": `attachment; filename="${gerado.nome}"`,
          "cache-control": "no-store",
        });
        res.end(gerado.pdf);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Não foi possível gerar o PDF.";
        json(res, error instanceof DomainError ? 400 : 500, { message });
      }
      return;
    }
    const pdf = /^\/api\/propostas\/([0-9a-f-]{36})\/pdf$/i.exec(url);
    if (req.method === "POST" && pdf) {
      const acesso = await papelDe(tokenDe(req));
      if (!acesso.papel) {
        json(res, acesso.status, { message: acesso.message ?? "Sem papel de equipe." });
        return;
      }
      const gerado = await gerarPdfDaProposta(admin, pdf[1]);
      if (!gerado.pdf) {
        json(res, gerado.status, { message: gerado.message ?? "Não foi possível gerar o PDF." });
        return;
      }
      res.writeHead(200, {
        "content-type": "application/pdf",
        "content-disposition": `attachment; filename="${gerado.nome ?? "proposta.pdf"}"`,
        "cache-control": "no-store",
      });
      res.end(gerado.pdf);
      return;
    }
    json(res, 404, { message: "Não encontrado." });
  })().catch(() => {
    if (!res.headersSent) json(res, 500, { message: "Não foi possível concluir." });
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`API de acesso em 127.0.0.1:${port}`);
  iniciarReenvioPortal(admin);
  if (process.env.PORTAL_CONSULTAS_URL && process.env.PORTAL_ERP_SECRET) {
    let avisou = false;
    const entregar = () => void cobrancaPortal.entregar().then(() => { avisou = false; }).catch(() => {
      if (!avisou) console.error("Cobrança do portal: confira se sql/portal-cobranca.sql foi executado.");
      avisou = true;
    });
    setInterval(entregar, 60_000).unref();
    setInterval(() => void cobrancaPortal.processar().catch(() => {
      console.error("Cobrança do portal: não foi possível executar a verificação periódica.");
    }), 5 * 60_000).unref();
  }
});
