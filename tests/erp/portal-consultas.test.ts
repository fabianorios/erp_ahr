import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { tratarPortalConsultas } from "../../server/portal-consultas.ts";
import { tratarPortalGlobal } from "../../server/portal-global.ts";
import { MENSAGEM_MIGRACAO_PORTAL } from "../../server/portal-migracao.ts";
import { lerValorPortal, validarConfiguracaoPortal } from "../../src/services/erp/portal-consultas.ts";

const cliente = "0b8e6c1a-3f4d-4a2b-8c7d-9e0f1a2b3c4d";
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
  function chamar(db: SupabaseClient, token: string, corpo?: unknown) {
    return tratarPortalConsultas(publico, db, token, corpo === undefined ? "GET" : "POST", cliente);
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

  it("preserva a leitura do histórico e recusa alterações por cliente", async () => {
    const { db, tabelas } = criarBanco();
    tabelas.erp_cliente_portal.push({
      cliente_id: cliente, versao: 1,
      corpo: JSON.stringify({ ...configuracao, evento_id: randomUUID(), tipo: "cliente.configuracao_alterada", erp_cliente_id: cliente, versao: 1 }),
      alterado_por: "admin", alterado_por_nome: "admin", criado_em: new Date().toISOString(),
      status: "aplicado", erro: null, enviado_em: null,
    });
    const antes = structuredClone(tabelas.erp_cliente_portal);
    const lido = await chamar(db, "admin");
    assert.equal(lido.status, 200);
    assert.equal(atual(lido).versao, 1);
    assert.equal((await chamar(db, "admin", { acao: "salvar", versao: 1, configuracao })).status, 410);
    assert.equal((await chamar(db, "financeiro", { acao: "reenviar" })).status, 410);
    assert.deepEqual(tabelas.erp_cliente_portal, antes);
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

describe("migrações do portal de consultas", () => {
  it("orienta a instalação completa quando faltam tabelas ou colunas", async () => {
    for (const [tabelaAusente, code] of [
      ["clients", "42703"],
      ["erp_cliente_portal", "PGRST205"],
      ["erp_portal_global", "42P01"],
    ]) {
      const { db, tabelas } = criarBanco();
      tabelas.erp_portal_precos = [];
      tabelas.erp_portal_global_meses = [];
      const incompleto = {
        from(tabela: string) {
          if (tabela !== tabelaAusente) return db.from(tabela);
          const resultado = { data: null, error: { code, message: "estrutura ausente" } };
          const q: any = {
            select: () => q, eq: () => q, order: () => q, limit: () => q, range: () => q,
            maybeSingle: async () => resultado,
            then: (resolve: (v: unknown) => unknown) => Promise.resolve(resultado).then(resolve),
          };
          return q;
        },
      } as unknown as SupabaseClient;
      if (tabelaAusente !== "erp_portal_global") {
        const r = await tratarPortalConsultas(publico, incompleto, "admin", "GET", cliente);
        assert.deepEqual(r, { status: 503, corpo: { message: MENSAGEM_MIGRACAO_PORTAL } });
      }
      if (tabelaAusente === "erp_portal_global") {
        const r = await tratarPortalGlobal(publico, incompleto, "admin", "GET", async () => ({}));
        assert.deepEqual(r, { status: 503, corpo: { message: MENSAGEM_MIGRACAO_PORTAL } });
      }
    }
  });

  it("mantém a instalação completa de acordo com os scripts individuais", () => {
    const ler = (nome: string) => readFileSync(new URL(`../../sql/${nome}`, import.meta.url), "utf8");
    const completo = ler("portal-instalacao-completa.sql");
    const ordem = [
      "pessoas.sql", "titulos-grupo.sql", "boleto-cora.sql", "boleto-cora-vencimento.sql",
      "nfse-nacional.sql", "nfse-parcelas.sql", "portal-consultas.sql", "portal-cobranca.sql", "portal-global.sql",
    ];
    let anterior = -1;
    ordem.forEach((nome, i) => {
      const marcador = `-- ===== ${i + 1}/${ordem.length}: sql/${nome} =====`;
      const posicao = completo.indexOf(marcador);
      assert.ok(posicao > anterior, nome);
      anterior = posicao;
      const conteudo = ler(nome).split("\n").map((linha) => {
        if (["BEGIN;", "COMMIT;"].includes(linha.trim())) return "-- Transação individual substituída pela transação única deste arquivo.";
        if (linha.trim() === "NOTIFY pgrst, 'reload schema';") return "-- Atualização do cache da API feita ao final deste arquivo.";
        return linha;
      }).join("\n").trimEnd();
      assert.ok(completo.includes(conteudo, posicao), `${nome} difere da instalação completa`);
    });
  });
});
