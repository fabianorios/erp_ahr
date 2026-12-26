import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";

type IconeNome = "inicio" | "cadastros" | "financeiro" | "pessoal" | "propostas" | "contratos" | "visitas" | "fluxo" | "margem";
type Item = { href: string; rotulo: string };
type Entrada =
  | { tipo: "link"; href: string; rotulo: string; icone: IconeNome }
  | { tipo: "grupo"; rotulo: string; icone: IconeNome; itens: Item[] };

const menu: Entrada[] = [
  { tipo: "link", href: "/", rotulo: "Início", icone: "inicio" },
  {
    tipo: "grupo",
    rotulo: "Cadastros",
    icone: "cadastros",
    itens: [
      { href: "/pessoas", rotulo: "Pessoas" },
      { href: "/centros", rotulo: "Centros" },
    ],
  },
  {
    tipo: "grupo",
    rotulo: "Financeiro",
    icone: "financeiro",
    itens: [
      { href: "/despesas", rotulo: "Contas a pagar" },
      { href: "/contas", rotulo: "Contas a receber" },
    ],
  },
  { tipo: "link", href: "/pessoal", rotulo: "Pessoal", icone: "pessoal" },
  { tipo: "link", href: "/propostas", rotulo: "Propostas", icone: "propostas" },
  { tipo: "link", href: "/contratos", rotulo: "Contratos", icone: "contratos" },
  { tipo: "link", href: "/visitas", rotulo: "Visitas", icone: "visitas" },
  { tipo: "link", href: "/fluxo", rotulo: "Fluxo", icone: "fluxo" },
  { tipo: "link", href: "/margem", rotulo: "Margem", icone: "margem" },
];

export function itemAtivo(href: string, caminho: string): boolean {
  if (href === "/") return caminho === "/";
  if (href === "/contas") return caminho === "/contas" || (caminho.startsWith("/contas/") && !caminho.startsWith("/contas/consulta"));
  return caminho === href || caminho.startsWith(`${href}/`);
}

export function Shell({
  email,
  papel,
  onSair,
  children,
}: {
  email: string;
  papel: string;
  onSair: () => void;
  children: ReactNode;
}) {
  const caminho = useLocation().pathname;
  const [menuAberto, setMenuAberto] = useState(false);
  const [grupos, setGrupos] = useState<Record<string, boolean>>({});

  useEffect(() => {
    setMenuAberto(false);
  }, [caminho]);

  useEffect(() => {
    setGrupos((atual) => {
      const proximo = { ...atual };
      let mudou = false;
      for (const entrada of menu) {
        if (entrada.tipo === "grupo" && entrada.itens.some((item) => itemAtivo(item.href, caminho)) && !proximo[entrada.rotulo]) {
          proximo[entrada.rotulo] = true;
          mudou = true;
        }
      }
      return mudou ? proximo : atual;
    });
  }, [caminho]);

  return (
    <div className={`erp-app ${menuAberto ? "menu-aberto" : ""}`}>
      {menuAberto && (
        <button type="button" aria-label="Fechar menu" className="erp-backdrop" onClick={() => setMenuAberto(false)} />
      )}
      <aside className={`erp-menu ${menuAberto ? "aberto" : ""}`}>
        <div className="border-b border-white/10 px-4 py-4">
          <Marca />
        </div>
        <nav aria-label="Menu principal">
          <p className="mb-2 px-2 text-xs font-semibold text-white/40">MENU PRINCIPAL</p>
          <ul>
            {(papel === "financeiro"
              ? [
                  { tipo: "link", href: "/pessoas", rotulo: "Pessoas", icone: "cadastros" } satisfies Entrada,
                  { tipo: "link", href: "/parametros/portal-consultas", rotulo: "Portal de consultas", icone: "financeiro" } satisfies Entrada,
                ]
              : papel === "admin"
                ? [...menu, { tipo: "link", href: "/parametros/portal-consultas", rotulo: "Portal de consultas", icone: "financeiro" } satisfies Entrada]
                : menu).map((entrada) =>
              entrada.tipo === "link" ? (
                <li key={entrada.href}>
                  <LinkMenu href={entrada.href} rotulo={entrada.rotulo} icone={entrada.icone} caminho={caminho} />
                </li>
              ) : (
                <li key={entrada.rotulo}>
                  <GrupoMenu
                    entrada={entrada}
                    caminho={caminho}
                    aberto={Boolean(grupos[entrada.rotulo])}
                    onToggle={() => setGrupos((atual) => ({ ...atual, [entrada.rotulo]: !atual[entrada.rotulo] }))}
                  />
                </li>
              ),
            )}
          </ul>
        </nav>
        <div className="border-t border-white/10 p-4">
          <div className="rounded-lg border border-white/10 bg-white/5 px-2 py-2">
            <div className="truncate text-xs font-medium">{email}</div>
            {papel && <div className="text-[10px] font-bold uppercase text-white/40">{papel}</div>}
          </div>
        </div>
      </aside>
      <div className="erp-conteudo">
        <header className="erp-topo">
          <div className="flex items-center gap-3">
            <button type="button" className="erp-menu-toggle" aria-label="Abrir menu" onClick={() => setMenuAberto(true)}>
              <Icone nome="painel" />
            </button>
            <div className="text-sm font-bold tracking-tight">
              ERP AHR
              <span className="ml-2 hidden font-normal text-white/50 sm:inline">| AHR BRASIL</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="hidden flex-col items-end leading-tight md:flex">
              <span className="max-w-[150px] truncate text-xs font-medium">{email}</span>
              <span className="text-[10px] font-bold uppercase tracking-tight text-white/50">Conectado</span>
            </div>
            <button type="button" className="text-[10px] text-white/70 hover:text-white hover:underline" onClick={onSair}>
              Sair
            </button>
            <div className="flex h-8 w-8 items-center justify-center rounded-full border border-white/20 bg-white/10 text-sm">
              {(email.trim().charAt(0) || "A").toUpperCase()}
            </div>
          </div>
        </header>
        <main>{children}</main>
      </div>
    </div>
  );
}

export function Marca() {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <div className="flex h-8 w-8 items-center justify-center rounded bg-[#00A896] text-white">
        <Icone nome="documento" />
      </div>
      <div className="flex flex-col">
        <span className="text-sm font-bold uppercase tracking-tighter text-white">ERP AHR</span>
        <span className="text-[10px] leading-none text-white/90">AHR BRASIL</span>
      </div>
    </div>
  );
}

export function TelaAcesso({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-md rounded-xl border bg-card p-6 text-card-foreground shadow">
        <div className="mb-4 inline-flex rounded-md bg-[#003366] px-3 py-2">
          <Marca />
        </div>
        <h1 className="text-2xl font-semibold">{titulo}</h1>
        <div className="mt-2 text-sm text-muted-foreground">{children}</div>
      </div>
    </main>
  );
}

function LinkMenu({ href, rotulo, icone, caminho }: { href: string; rotulo: string; icone: IconeNome; caminho: string }) {
  const ativo = itemAtivo(href, caminho);
  return (
    <Link to={href} className="erp-item" data-ativo={ativo ? "true" : "false"} aria-current={ativo ? "page" : undefined}>
      <Icone nome={icone} />
      <span className="erp-rotulo">{rotulo}</span>
    </Link>
  );
}

function GrupoMenu({
  entrada,
  caminho,
  aberto,
  onToggle,
}: {
  entrada: Extract<Entrada, { tipo: "grupo" }>;
  caminho: string;
  aberto: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="erp-grupo">
      <button type="button" className="erp-item" data-ativo="false" aria-expanded={aberto} onClick={onToggle}>
        <Icone nome={entrada.icone} />
        <span className="erp-rotulo">{entrada.rotulo}</span>
        <Icone nome="chevron" className={`erp-chevron ${aberto ? "aberto" : ""}`} />
      </button>
      {aberto && (
        <ul className="erp-subs">
          {entrada.itens.map((item) => {
            const subAtivo = itemAtivo(item.href, caminho);
            return (
              <li key={item.href}>
                <Link to={item.href} className="erp-sub" data-ativo={subAtivo ? "true" : "false"} aria-current={subAtivo ? "page" : undefined}>
                  <span className="erp-bolinha" />
                  <span className="erp-rotulo">{item.rotulo}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Icone({ nome, className }: { nome: IconeNome | "documento" | "painel" | "chevron"; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {tracos(nome)}
    </svg>
  );
}

function tracos(nome: IconeNome | "documento" | "painel" | "chevron"): ReactNode {
  switch (nome) {
    case "inicio":
      return <path d="M3 10.5 12 3l9 7.5V21a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />;
    case "cadastros":
      return (
        <>
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="3" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a3 3 0 0 1 0 5.75" />
        </>
      );
    case "financeiro":
      return (
        <>
          <rect x="3" y="6" width="18" height="13" rx="2" />
          <path d="M3 10h18" />
        </>
      );
    case "pessoal":
      return (
        <>
          <circle cx="12" cy="8" r="3" />
          <path d="M5 20a7 7 0 0 1 14 0" />
        </>
      );
    case "propostas":
      return (
        <>
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5" />
        </>
      );
    case "contratos":
      return (
        <>
          <path d="M8 3h8l4 4v14H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
          <path d="M8 13h8M8 17h5" />
        </>
      );
    case "visitas":
      return (
        <>
          <path d="M9 5h6a1 1 0 0 1 1 1v1H8V6a1 1 0 0 1 1-1z" />
          <path d="M8 7H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-2" />
          <path d="M9 13h6M9 17h4" />
        </>
      );
    case "fluxo":
      return <path d="M4 19V5M4 19h16M7 15l4-4 3 3 5-6" />;
    case "margem":
      return <path d="M19 5 5 19M7.5 7.5h.01M16.5 16.5h.01" />;
    case "documento":
      return (
        <>
          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
          <path d="M14 3v5h5M8 13h8M8 17h5" />
        </>
      );
    case "painel":
      return (
        <>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M9 4v16" />
        </>
      );
    case "chevron":
      return <path d="m9 18 6-6-6-6" />;
  }
}
