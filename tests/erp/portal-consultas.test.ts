import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { after, before, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tratarPortalConsultas } from "../../server/portal-consultas.ts";
import { lerValorPortal, validarConfiguracaoPortal } from "../../src/services/erp/portal-consultas.ts";

const cliente = "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d";
const segredo = "segredo-ficticio-para-testes-com-32-caracteres";
const configuracao = {
  vigente_desde: null,
  ativo: true,
  produtos: [
    { produto: "receita_cnpj", preco_centavos: 50 },
    { produto: "serasa", preco_centavos: 1200, limite_mensal_centavos: 6000 },
  ],
  limite_mensal_centavos: 100000,
  faturamento: { modalidade: "pre_pago", meio: "pix" },
};

type Linha = Record<string, any>;

function criarBanco() {
  const tabelas: Record<string, Linha[]> = {
    clients: [{ id: cliente, name: "Cliente fictício", cliente: true }],
    user_roles: ["admin", "financeiro", "consultor", "editor", "beta_tester"].map((role) => ({ user_id: role, role })),
    erp_cliente_portal: [],
    erp_centros_custo: [],
  };
  const db = {
    from(tabela: string) {
      let filtros: [string, unknown][] = [];
      let alteracao: Linha | null = null;
      let limite = Infinity;
      let unico = false;
      const executar = () => {
        const linhas = tabelas[tabela].filter((l) => filtros.every(([k, v]) => l[k] === v));
        if (alteracao) for (const l of linhas) Object.assign(l, alteracao);
        const dados = linhas.slice(0, limite).map((l) => ({ ...l }));
        return { data: unico ? dados[0] ?? null : dados, error: null };
      };
      const q: any = {
        select: () => q,
        eq: (k: string, v: unknown) => { filtros = [...filtros, [k, v]]; return q; },
        order: () => { tabelas[tabela].sort((a, b) => (b.versao ?? 0) - (a.versao ?? 0)); return q; },
        limit: (n: number) => { limite = n; return q; },
        maybeSingle: () => { unico = true; return q; },
        update: (v: Linha) => { alteracao = v; return q; },
        then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(executar).then(resolve, reject),
      };
      return q;
    },
    async rpc(_nome: string, args: Linha) {
      const atual = Math.max(0, ...tabelas.erp_cliente_portal.map((l) => l.versao));
      if (args.p_versao_esperada !== atual) return { data: null, error: { message: "PORTAL_CONFLITO" } };
      for (const l of tabelas.erp_cliente_portal) if (l.status === "pendente") l.status = "substituido";
      const ultimaPortal = tabelas.erp_cliente_portal.find((l) => l.versao === atual)?.versao_portal ?? 0;
      const versao = Math.max(atual, ultimaPortal) + 1;
      const linha = {
        cliente_id: args.p_cliente_id,
        versao,
        corpo: JSON.stringify({
          ...args.p_config,
          evento_id: randomUUID(),
          tipo: "cliente.configuracao_alterada",
          erp_cliente_id: args.p_cliente_id,
          versao,
        }),
        alterado_por: args.p_usuario,
        alterado_por_nome: args.p_nome,
        criado_em: new Date().toISOString(),
        status: "pendente",
        erro: null,
        enviado_em: null,
        versao_portal: null,
      };
      tabelas.erp_cliente_portal.push(linha);
      return { data: [{ ...linha }], error: null };
    },
  };
  return { tabelas, db: db as unknown as SupabaseClient };
}

const publico = {
  auth: {
    async getUser(token: string) {
      if (token === "invalido") return { data: { user: null }, error: new Error("inválido") };
      return { data: { user: { id: token, email: `${token}@exemplo.com`, user_metadata: {} } }, error: null };
    },
  },
} as unknown as SupabaseClient;

describe("configuração do portal de consultas", () => {
  let modo: "ok" | "falha" | "ignorado" = "ok";
  const recebidos: { corpo: string; assinaturaValida: boolean }[] = [];
  const servidor = createServer(async (req, res) => {
    const partes: Buffer[] = [];
    for await (const p of req) partes.push(p as Buffer);
    const corpo = Buffer.concat(partes).toString("utf8");
    const timestamp = String(req.headers["x-integracao-timestamp"]);
    const esperada = createHmac("sha256", segredo).update(`${timestamp}.${corpo}`).digest("hex");
    const assinaturaValida = req.method === "POST" && req.url === "/api/v1/interno/erp/eventos" &&
      req.headers["content-type"] === "application/json" &&
      req.headers["x-integracao-assinatura"] === esperada &&
      Math.abs(Date.now() - Date.parse(timestamp)) < 5000;
    recebidos.push({ corpo, assinaturaValida });
    res.setHeader("content-type", "application/json");
    if (modo === "falha" || !assinaturaValida) {
      res.writeHead(modo === "falha" ? 503 : 401);
      res.end(JSON.stringify({ erro: { mensagem: "Envio recusado." } }));
      return;
    }
    const evento = JSON.parse(corpo);
    if (modo === "ignorado") {
      res.end(JSON.stringify({ status: "ignorado", motivo: "versao_antiga", versao: evento.versao, ultima_versao: 5 }));
      return;
    }
    res.end(JSON.stringify({
      status: Date.parse(evento.vigente_desde) > Date.now() ? "agendado" : "aplicado",
      versao: evento.versao,
    }));
  });

  before(async () => {
    await new Promise<void>((resolve) => servidor.listen(0, "127.0.0.1", resolve));
    const endereco = servidor.address();
    assert.ok(endereco && typeof endereco === "object");
    process.env.PORTAL_CONSULTAS_URL = `http://127.0.0.1:${endereco.port}`;
    process.env.PORTAL_ERP_SECRET = segredo;
  });
  after(async () => {
    servidor.closeAllConnections();
    await new Promise<void>((resolve) => servidor.close(() => resolve()));
    delete process.env.PORTAL_CONSULTAS_URL;
    delete process.env.PORTAL_ERP_SECRET;
  });

  function chamar(db: SupabaseClient, token: string, corpo?: unknown) {
    return tratarPortalConsultas(publico, db, token, corpo === undefined ? "GET" : "POST", cliente, async () => corpo);
  }
  const atual = (r: { corpo: unknown }) => (r.corpo as any).historico[0];

  it("restringe leitura, gravação e reenvio a administradores e financeiro", async () => {
    const { db, tabelas } = criarBanco();
    assert.equal((await chamar(db, "")).status, 401);
    assert.equal((await chamar(db, "invalido")).status, 401);
    for (const papel of ["consultor", "editor", "beta_tester", "sem_papel"]) {
      assert.equal((await chamar(db, papel)).status, 403);
      assert.equal((await chamar(db, papel, { acao: "salvar", versao: 0, configuracao })).status, 403);
      assert.equal((await chamar(db, papel, { acao: "reenviar" })).status, 403);
    }
    assert.equal(tabelas.erp_cliente_portal.length, 0);
    assert.equal((await chamar(db, "admin")).status, 200);
    assert.equal((await chamar(db, "financeiro")).status, 200);
  });

  it("envia o contrato assinado, preserva pendências e reenvia o mesmo evento", async () => {
    modo = "ok";
    const { db } = criarBanco();
    const primeiro = await chamar(db, "admin", { acao: "salvar", versao: 0, configuracao });
    assert.equal(primeiro.status, 200);
    assert.equal(atual(primeiro).status, "aplicado");
    const evento = JSON.parse(recebidos.at(-1)!.corpo);
    assert.equal(recebidos.at(-1)!.assinaturaValida, true);
    assert.deepEqual(Object.keys(evento).sort(), [
      "ativo", "erp_cliente_id", "evento_id", "faturamento", "limite_mensal_centavos",
      "produtos", "tipo", "versao", "vigente_desde",
    ]);
    assert.equal(evento.tipo, "cliente.configuracao_alterada");
    assert.equal(evento.erp_cliente_id, cliente);
    assert.equal(evento.versao, 1);
    assert.deepEqual(evento.produtos, configuracao.produtos);
    assert.equal(atual(primeiro).alterado_por, "admin@exemplo.com");

    assert.equal((await chamar(db, "financeiro", { acao: "salvar", versao: 0, configuracao })).status, 409);

    modo = "falha";
    const posPago = {
      ...configuracao,
      vigente_desde: new Date(Date.now() + 86400000).toISOString(),
      faturamento: {
        modalidade: "pos_pago", meio: "boleto", limite_credito_centavos: 50000,
        dia_fechamento: 30, dia_vencimento: 10, emissao: "aprovacao",
      },
    };
    const segundo = await chamar(db, "financeiro", { acao: "salvar", versao: 1, configuracao: posPago });
    assert.equal(segundo.status, 200);
    assert.equal(atual(segundo).status, "pendente");
    assert.equal(atual(segundo).erro, "Envio recusado.");
    const pendente = recebidos.at(-1)!.corpo;

    modo = "ok";
    const reenviado = await chamar(db, "financeiro", { acao: "reenviar" });
    assert.equal(atual(reenviado).status, "agendado");
    assert.equal(recebidos.at(-1)!.corpo, pendente);
    assert.equal(recebidos.at(-1)!.assinaturaValida, true);

    modo = "ignorado";
    const ignorado = await chamar(db, "admin", { acao: "salvar", versao: 2, configuracao });
    assert.equal(atual(ignorado).status, "ignorado");
    modo = "ok";
    const corrigido = await chamar(db, "admin", { acao: "salvar", versao: 3, configuracao });
    assert.equal(atual(corrigido).versao, 6);
    assert.equal(atual(corrigido).status, "aplicado");
  });

  it("mantém a configuração pendente quando a integração não está configurada", async () => {
    const { db } = criarBanco();
    delete process.env.PORTAL_ERP_SECRET;
    try {
      const r = await chamar(db, "admin", { acao: "salvar", versao: 0, configuracao });
      assert.equal(r.status, 200);
      assert.equal(atual(r).status, "pendente");
      assert.match(atual(r).erro, /não está configurada/);
    } finally {
      process.env.PORTAL_ERP_SECRET = segredo;
    }
  });

  it("valida preços, limites, vigência e faturamento", () => {
    assert.equal(lerValorPortal("1.234,56", "Preço"), 123456);
    assert.equal(lerValorPortal("0", "Preço"), 0);
    assert.equal(lerValorPortal("0.50", "Preço"), 50);
    for (const valor of ["", "-1", "1,234", "abc", "10000000,01"]) {
      assert.throws(() => lerValorPortal(valor, "Preço"));
    }
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, produtos: [{ produto: "serasa", preco_centavos: 1.5 }] }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, produtos: [{ produto: "outro", preco_centavos: 1 }] }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, produtos: [configuracao.produtos[0], configuracao.produtos[0]] }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, limite_mensal_centavos: -1 }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, faturamento: { modalidade: "pos_pago", meio: "pix" } }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, vigente_desde: "2020-01-01T00:00:00Z" }));
    assert.throws(() => validarConfiguracaoPortal({ ...configuracao, vigente_desde: "2099-02-30T00:00:00Z" }));
    assert.equal(validarConfiguracaoPortal({ ...configuracao, limite_mensal_centavos: null }).limite_mensal_centavos, null);
  });
});
