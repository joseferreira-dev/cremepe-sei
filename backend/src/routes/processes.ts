import { Router, Request, Response } from "express";
import multer from "multer";
import { unlink, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { prisma } from "../db/prisma.js";
import { authMiddleware } from "../middleware/auth.js";
import { consultarProcedimento, listarAndamentos, listarUnidades, isProcessoConcluido, montarUnidadesParaBusca } from "../services/sei.js";
import { gerarResumo } from "../services/gemini.js";
import { extrairTexto } from "../services/fileExtractor.js";
import { sugerirEncaminhamento, sugerirPorTipo, aplicarRegraReembolso } from "../services/encaminhamento.js";
import { CAMPOS_BUSCA, montarBuscaNormalizada, normalizarBusca, tokenizarBusca } from "../services/busca.js";
import { registrarAuditoria } from "../utils/audit.js";
import { ehNumeroSeiValido, normalizarTagIds } from "../utils/validacao.js";
import { criarSerializador } from "../utils/concorrencia.js";

const UPLOAD_DIR = join(process.cwd(), "uploads");

if (!existsSync(UPLOAD_DIR)) {
  mkdirSync(UPLOAD_DIR, { recursive: true });
}

const upload = multer({
  dest: UPLOAD_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = [".pdf", ".doc", ".docx", ".odt", ".txt", ".xls", ".xlsx", ".csv", ".jpg", ".jpeg", ".png", ".gif", ".bmp", ".tiff", ".webp"];
    const ext = "." + file.originalname.split(".").pop()?.toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error(`Tipo de arquivo não suportado: ${ext}`));
    }
  },
});

const router = Router();

router.use(authMiddleware);

// Sugestão de encaminhamento: nova demanda (texto e/ou arquivos) → unidade destino,
// a partir dos andamentos de processos semelhantes da base histórica.
router.post("/sugestao-encaminhamento", upload.array("files", 20), async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[]) || [];
  const tempPaths: string[] = [];

  try {
    const descricao = (req.body.descricao || "").trim();
    const tipo = (req.body.tipo || "").trim();

    if (!descricao && files.length === 0) {
      res.status(400).json({ error: "Descreva a demanda ou envie arquivos para analisar." });
      return;
    }

    // Concatena apenas o conteúdo (sem rótulos) para não poluir a consulta com
    // termos estruturais como "descrição" ou "arquivo".
    const partes: string[] = [];
    if (tipo) partes.push(tipo);
    if (descricao) partes.push(descricao);

    for (const file of files) {
      tempPaths.push(file.path);
      try {
        const texto = await extrairTexto(file.path, file.originalname);
        if (texto.trim()) partes.push(texto);
      } catch (err: any) {
        console.warn(`[ENCAMINHAMENTO] Falha ao extrair texto de ${file.originalname}: ${err.message}`);
      }
    }

    const textoCompleto = partes.join("\n\n");

    if (!textoCompleto.trim()) {
      res.status(422).json({ error: "Nao foi possivel extrair texto dos arquivos enviados." });
      return;
    }

    if (textoCompleto.length > 90000) {
      res.status(413).json({ error: "Texto excessivo. Envie menos arquivos ou reduza a descricao da demanda." });
      return;
    }

    let resultado = await sugerirEncaminhamento(textoCompleto);
    if (resultado.estrategia === "nenhuma" && tipo) {
      const porTipo = await sugerirPorTipo(tipo);
      if (porTipo.estrategia === "tipo") resultado = porTipo;
    }
    resultado = await aplicarRegraReembolso(resultado, textoCompleto);

    const top = resultado.sugestoes[0];
    await registrarAuditoria(
      req,
      "sugerir encaminhamento",
      "-",
      `${files.length} arquivo(s)${descricao ? " + descricao" : ""} -> ${top ? `${top.sigla} (${Math.round(top.peso * 100)}%)` : "sem sugestao"}`
    );

    res.json(resultado);
  } catch (error: any) {
    console.error("[ENCAMINHAMENTO] Erro:", error);
    res.status(500).json({ error: "Erro ao sugerir encaminhamento." });
  } finally {
    for (const p of tempPaths) {
      unlink(p, () => {});
    }
  }
});

interface SyncResult {
  status: "success" | "skipped" | "error";
  mensagem: string;
  /** Presente quando ESTE sync mudou o status (ex.: contagem de
   *  reaberturas/finalizações no lote) — status antes/depois já estavam em
   *  memória, custo zero. */
  statusAnterior?: string;
  statusNovo?: string;
}

interface ProcessoAcesso {
  nivelAcesso: string | null;
  unidades: string | null;
  unidadeAtual: string | null;
}

export function siglasDoProcesso(process: ProcessoAcesso): string[] {
  const processUnidades = JSON.parse(process.unidades || "[]");
  const processUnidadeAtual = process.unidadeAtual ? JSON.parse(process.unidadeAtual) : null;
  return [
    ...processUnidades.map((u: any) => u.sigla),
    ...(processUnidadeAtual?.sigla ? [processUnidadeAtual.sigla] : []),
  ];
}

export function verificarAcessoProcesso(
  process: ProcessoAcesso,
  userRole: string,
  userUnitSiglas: string[],
): { permitido: boolean; motivo?: string } {
  if (userRole === "admin") return { permitido: true };
  if (userRole === "analista") {
    // Papel conhecido de visibilidade completa — sem restrição por unidade ou
    // nível de acesso (só as ações exclusivas de admin são negadas à parte).
    return { permitido: true };
  }
  // assistente E qualquer papel desconhecido (fail-closed): acesso apenas às
  // unidades vinculadas do usuário — um role invito no banco nunca amplia acesso.
  const isInUserUnits = siglasDoProcesso(process).some((s) => userUnitSiglas.includes(s));
  if (!isInUserUnits) {
    return { permitido: false, motivo: "Acesso negado a este processo." };
  }
  return { permitido: true };
}

async function permissaoDeAcesso(userId: string, process: ProcessoAcesso) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  const userRole = user?.role || "assistente";
  if (userRole === "admin") {
    return { userRole, userUnitSiglas: [] as string[], acesso: { permitido: true } as { permitido: boolean; motivo?: string } };
  }
  const userUnits = await prisma.userUnit.findMany({ where: { userId } });
  const userUnitSiglas = userUnits.map((u) => u.unitSigla);
  return { userRole, userUnitSiglas, acesso: verificarAcessoProcesso(process, userRole, userUnitSiglas) };
}

/**
 * Unidades pelas quais o processo passou, derivadas dos andamentos. Usadas quando o processo não tem unidades abertas (ex.: finalizado ou anexado).
 * Aceita tanto o formato bruto do SEI (`{ Unidade: { IdUnidade, Sigla, Descricao } }`)
 * quanto o formato armazenado em `processes.andamentos` (`{ unidade: sigla }`).
 */
/**
 * Unidades persistidas no processo:
 * - `finalizado` → o HISTÓRICO (unidades pelas quais passou) — junto com
 *   eventuais abertas residuais do SEI (caso de herança: pai finalizado com o
 *   filho ainda aberto em alguma unidade, ex.: 26.17.000011800-0);
 * - em aberto → as abertas no SEI (o histórico fica por conta da exibição no
 *   detalhe, que mescla `unidades` + andamentos).
 */
export function unidadesGravadas(
  novoStatus: string,
  abertas: { id: string; sigla: string; descricao: string }[],
  historico: { id: string; sigla: string; descricao: string }[],
): { id: string; sigla: string; descricao: string }[] {
  if (novoStatus === "finalizado") {
    if (historico.length === 0) return abertas;
    const siglas = new Set(historico.map((u) => u.sigla));
    return [...historico, ...abertas.filter((a) => !siglas.has(a.sigla))];
  }
  if (abertas.length > 0) return abertas;
  return historico;
}

export function unidadesDeHistorico(andamentos: any[]): { id: string; sigla: string; descricao: string }[] {
  const mapa = new Map<string, { id: string; sigla: string; descricao: string }>();
  for (const a of andamentos) {
    const un = a?.Unidade;
    if (un?.IdUnidade) {
      if (!mapa.has(un.IdUnidade)) {
        mapa.set(un.IdUnidade, { id: un.IdUnidade, sigla: un.Sigla || "", descricao: un.Descricao || "" });
      }
      continue;
    }
    const sigla = typeof a?.unidade === "string" ? a.unidade.trim() : "";
    if (sigla && !mapa.has(sigla)) {
      mapa.set(sigla, { id: "", sigla, descricao: "" });
    }
  }
  return Array.from(mapa.values());
}

/**
 * Aplica os filtros `andamentos=0` (processo SEM andamentos) e `documentos=0`
 * (sem menção a "Documento") ao where da listagem. Combinados, as DUAS
 * condições precisam valer — antes, a condição `andamentos = "[]"` era apagada
 * e só a de documentos valia, devolvendo processos COM andamentos.
 * (andamentos é String não-nullable no schema: NULL nunca existe no banco.)
 */
export function aplicarFiltrosAndamentosDocumentos(
  where: Record<string, any>,
  andamentos: string | undefined,
  documentos: string | undefined,
): void {
  if (andamentos === "0") where.andamentos = "[]";
  if (documentos !== "0") return;

  const filtroDocumentos = { not: { contains: "Documento" } };
  if (where.andamentos !== undefined) {
    where.AND = [
      ...(where.AND || []),
      { andamentos: where.andamentos },
      { andamentos: filtroDocumentos },
    ];
    delete where.andamentos;
  } else {
    where.andamentos = filtroDocumentos;
  }
}

/**
 * Decide se o histórico de andamentos deve ser rebuscado nesta sincronização.
 *
 * Além das mudanças detectadas pelo campo `UltimoAndamento` (que o SEI
 * alimenta só com certos tipos de evento — ex.: assinaturas e blocos não
 * contam), refaz o histórico quando a última sincronização tem mais de 7 dias
 * (limite de defasagem para eventos que o campo não conta) ou quando o sync é
 * individual/forçado (clique do usuário espera dado fresco).
 */
export function deveBuscarHistorico(p: {
  andamentoMudou: boolean;
  andamentosVazios: boolean;
  forcar: boolean;
  sincronizadoEm: Date | string | number | null | undefined;
  agora?: number;
}): boolean {
  if (p.andamentoMudou || p.andamentosVazios || p.forcar) return true;
  const t = new Date(p.sincronizadoEm ?? 0).getTime();
  const agora = p.agora ?? Date.now();
  if (!Number.isFinite(t)) return true;
  return agora - t > 7 * 24 * 60 * 60 * 1000;
}

/**
 * Filtro de período sobre `dataAutuacao` ("DD/MM/YYYY") comparado a datas ISO
 * (`YYYY-MM-DD`, formato do `<input type="date">`).
 */
export function dentroDoPeriodo(
  dataAutuacao: string | null | undefined,
  dateFrom: string,
  dateTo: string,
): boolean {
  if (!dataAutuacao) return false;
  const d = dataAutuacao.replace(/(\d{2})\/(\d{2})\/(\d{4})/, "$3-$2-$1");
  if (dateFrom && d < dateFrom) return false;
  if (dateTo && d > dateTo) return false;
  return true;
}

/**
 * Decide se a sincronização pode pular a atualização ("Sem alterações").
 *
 * A reabertura por herança reversa (processo aberto anexa este número) é
 * devida apenas quando o filho NÃO está concluído — e nesse caso
 * `concluido !== statusFinalizado` já impede o pulo (o update roda e reabre).
 * Com o filho concluído, o status permanece `finalizado` mesmo com pai aberto
 * (DOCS §status: "finalizado se concluído ou pai finalizado; senão... reabre").
 */
export function syncSemAlteracoes(p: {
  andamentoMudou: boolean;
  vinculosMudaram: boolean;
  paiFinalizado: boolean;
  andamentosNovos: boolean;
  concluido: boolean;
  statusFinalizado: boolean;
}): boolean {
  if (p.andamentoMudou || p.vinculosMudaram || p.paiFinalizado || p.andamentosNovos) return false;
  return p.concluido === p.statusFinalizado;
}

/** Sincronizações do mesmo processo são serializadas (sem execução concorrente). */
const executarSyncSerializado = criarSerializador();

/**
 * Fila única de escrita do `processes` — create/update/delete compartilham a
 * mesma cadeia de promessas e rodam UM de cada vez. O SQLite serializa
 * escritas por arquivo; com5 atualizações simultâneas (sincronização em
 * lote), o engine do Prisma espera o lock de forma SÍNCRONA nas worker
 * threads e o detentor do lock não consegue thread para o COMMIT — deadlock
 * interno e `P1008 Socket timeout` (prisma#29870, reproduzido em lote real).
 * Com1 write em voo + WAL, a espera desaparece: cada atualização custa ~ms.
 */
let filaEscrita: Promise<unknown> = Promise.resolve();
export function comFilaDeEscrita<T>(op: () => Promise<T>): Promise<T> {
  const resultado = filaEscrita.then(op, op);
  filaEscrita = resultado.then(() => undefined, () => undefined);
  return resultado;
}

/**
 * JSON de `unidadeAtual` a partir da resposta do consult: o campo CFM
 * `UnidadeAtual` quando existir, senão a unidade que respondeu
 * (`UnidadeConsulta`). É o atalho da próxima sincronização — sem ele, o
 * SEI v3.1 não devolve unidade nenhuma e todo consult varre as127
 * unidades (média de36 ≈ 34 s por processo).
 */
function unidadeAtualJson(
  seiData: {
    UnidadeAtual?: { IdUnidade: string; Sigla: string; Descricao: string } | null;
    UnidadeConsulta?: { IdUnidade: string; Sigla: string; Descricao: string } | null;
  },
  anterior?: string | null,
): string | null {
  const u = seiData.UnidadeAtual || seiData.UnidadeConsulta || null;
  if (!u) return anterior ?? null;
  if (u.Sigla) return JSON.stringify({ id: u.IdUnidade, sigla: u.Sigla, descricao: u.Descricao || "" });
  try {
    const a = anterior ? JSON.parse(anterior) : null;
    if (a && a.id === u.IdUnidade) return anterior!; // mesma unidade: mantém sigla/descrição já gravados
  } catch { /* ignore */ }
  return JSON.stringify({ id: u.IdUnidade, sigla: u.Sigla, descricao: u.Descricao || "" });
}

export function syncProcesso(procId: string, opcoes?: { forcarHistorico?: boolean }): Promise<SyncResult> {
  return executarSyncSerializado(procId, () => executaSyncProcesso(procId, opcoes));
}

async function executaSyncProcesso(procId: string, opcoes?: { forcarHistorico?: boolean }): Promise<SyncResult> {
  const proc = await prisma.process.findUnique({ where: { id: procId } });
  if (!proc) return { status: "error", mensagem: "Processo não encontrado." };

  let unidadeAtualId: string | undefined;
  try {
    const ua = proc.unidadeAtual ? JSON.parse(proc.unidadeAtual) : null;
    unidadeAtualId = ua?.id;
  } catch { /* ignore */ }

  const seiData = await consultarProcedimento(proc.numeroSei, unidadeAtualId);

  const unidadesAbertas = (seiData.UnidadesProcedimentoAberto || []).map((u) => ({
    id: u.Unidade.IdUnidade,
    sigla: u.Unidade.Sigla,
    descricao: u.Unidade.Descricao,
  }));
  const unidadesReais = [...unidadesAbertas];

  const ultimoAndamentoAntigoObj = proc.ultimoAndamento ? JSON.parse(proc.ultimoAndamento) : null;
  const ultimoAndamentoNovo = seiData.UltimoAndamento?.Descricao || null;
  const ultimoAndamentoAntigo = ultimoAndamentoAntigoObj?.descricao ?? null;
  // Compara também o dataHora: as descrições se repetem ("Conclusão do processo
  // na unidade" antes e depois) e comparar só a descrição fazia o sync pular a
  // atualização — ex.: 26.17.000006335-4 perdeu os andamentos de 19/10 e o
  // anexado 26.17.000011164-2 porque o último andamento tinha a mesma descrição.
  const andamentoMudou =
    ultimoAndamentoNovo !== ultimoAndamentoAntigo ||
    (seiData.UltimoAndamento?.DataHora || null) !== (ultimoAndamentoAntigoObj?.dataHora ?? null);
  const andamentosVazios = !proc.andamentos || JSON.parse(proc.andamentos || "[]").length === 0;

  // Vínculos (relacionados/anexados) podem mudar sem nenhum andamento novo no
  // processo (ex.: anexação a processo concluído) — compara para não pular a
  // atualização no retorno "Sem alterações". Mesmo mapeamento gravado abaixo.
  const mapearVinculos = (lista: any[] | undefined) =>
    JSON.stringify((lista || []).map((p) => ({ id: p.IdProcedimento, numero: p.ProcedimentoFormatado, tipo: p.TipoProcedimento?.Nome || "" })));
  const relacionadosNovos = mapearVinculos(seiData.ProcedimentosRelacionados);
  const anexadosNovos = mapearVinculos(seiData.ProcedimentosAnexados);
  const vinculosMudaram =
    relacionadosNovos !== proc.procedimentosRelacionados || anexadosNovos !== proc.procedimentosAnexados;

  let andamentosSync: any[] = [];
  let unidadesComDados: string[] = [];

  if (deveBuscarHistorico({
    andamentoMudou,
    andamentosVazios,
    forcar: !!opcoes?.forcarHistorico,
    sincronizadoEm: proc.sincronizadoEm,
  })) {
    let todasUnidades: any[] = [];
    try { todasUnidades = await listarUnidades(); } catch { /* ignore */ }

    const aplicarResultado = (resultado: { andamentos: any[]; completo: boolean }): boolean => {
      // Lote incompleto (ex.: timeout de 12s em algum lote SOAP) é descartado:
      // substituir o histórico armazenado por uma lista parcial apagaria
      // andamentos — o refetch acontece na próxima sincronização.
      if (!resultado.completo) return false;
      andamentosSync = resultado.andamentos;
      if (andamentosSync.length > 0) {
        unidadesComDados = Array.from(new Set(andamentosSync.map((a: any) => a.Unidade?.IdUnidade).filter(Boolean)));
      }
      return true;
    };

    // Estágio1 — só as unidades CONHECIDAS (unidadeSincronizacao ∪ abertas):
    // 1–3 unidades em uma rodada (~1 s) em vez das127 (~13 s). Confia no
    // resultado apenas se ele bate com o último andamento que o SEI reporta:
    // a base cobre o histórico, as abertas cobrem o que é novo — se o topo
    // não está aqui, o conjunto conhecido está incompleto e vale o completo.
    const temBase = (() => {
      if (!proc.unidadeSincronizacao) return false;
      try {
        const v = JSON.parse(proc.unidadeSincronizacao);
        return Array.isArray(v) ? v.length > 0 : Boolean(v);
      } catch {
        return true; // formato legado (id cru)
      }
    })();
    const ultimo = seiData.UltimoAndamento;
    const topoConfere = (r: { andamentos: any[] }) =>
      ultimo
        ? r.andamentos.some((a) => a.DataHora === ultimo.DataHora && a.Descricao === ultimo.Descricao)
        : r.andamentos.length > 0;

    let buscarCompleto = !temBase; // sem base: completa é a única fonte (custo pago uma vez)
    if (!buscarCompleto) {
      const conhecidas = montarUnidadesParaBusca(proc.unidadeSincronizacao, unidadesAbertas, []);
      if (conhecidas.length > 0) {
        try {
          const parcial = await listarAndamentos(proc.numeroSei, conhecidas);
          if (!(parcial.completo && topoConfere(parcial))) buscarCompleto = true;
          else aplicarResultado(parcial);
        } catch {
          buscarCompleto = true;
        }
      } else {
        buscarCompleto = true;
      }
    }

    // Fallback completo — mesma completude de sempre, com as prioritárias
    // (SEATE > GABIN > PROTOCOLO) na frente da fila do catálogo.
    if (buscarCompleto) {
      const completo = montarUnidadesParaBusca(proc.unidadeSincronizacao, unidadesAbertas, todasUnidades);
      if (completo.length > 0) {
        try {
          aplicarResultado(await listarAndamentos(proc.numeroSei, completo));
        } catch { /* ignore */ }
      }
    }
  }

  const andamentosSyncParsed = andamentosSync.map((a) => ({
    id: a.IdAndamento, descricao: a.Descricao, dataHora: a.DataHora,
    usuario: a.Usuario?.Nome || "", unidade: a.Unidade?.Sigla || "",
  }));
  const ultimoAndSync = andamentosSyncParsed.length > 0 ? andamentosSyncParsed[0] : null;

  // Andamentos finais: os buscados agora, senão os já acumulados no banco.
  // O fallback de `unidades` precisa deles — sem isso, syncs sem fetch novo
  // sobrescreviam `unidades` com [] (caso dos processos anexados).
  const andamentosFinais: any[] = andamentosSync.length > 0 ? andamentosSync : JSON.parse(proc.andamentos || "[]");

  const relatedNumeros = (seiData.ProcedimentosRelacionados || []).map((p) => p.ProcedimentoFormatado);
  const anexadosNumeros = (seiData.ProcedimentosAnexados || []).map((p) => p.ProcedimentoFormatado);
  const soRelacionados = relatedNumeros.filter((n) => !anexadosNumeros.includes(n));

  const parentStatusMap = new Map<string, string>();
  if (soRelacionados.length > 0) {
    const parents = await prisma.process.findMany({ where: { numeroSei: { in: soRelacionados } }, select: { numeroSei: true, statusSistema: true } });
    for (const p of parents) parentStatusMap.set(p.numeroSei, p.statusSistema);
  }

  // Herança reversa: processos que anexam este número. Se algum está finalizado → filho finaliza;
  // se algum está aberto → filho reabre (a herança reversa acompanha o pai).
  let paiFinalizado = false;
  let paiAberto = false;
  const anexadores = await prisma.process.findMany({
    where: { id: { not: proc.id }, procedimentosAnexados: { contains: proc.numeroSei } },
    select: { statusSistema: true, procedimentosAnexados: true },
  });
  for (const other of anexadores) {
    try {
      const anexados = JSON.parse(other.procedimentosAnexados || "[]");
      if (anexados.some((a: any) => a.numero === proc.numeroSei)) {
        if (other.statusSistema === "finalizado") paiFinalizado = true;
        else paiAberto = true;
      }
    } catch { /* ignore */ }
  }

  const concluido = isProcessoConcluido(
    unidadesReais,
    ultimoAndSync || (seiData.UltimoAndamento ? { descricao: seiData.UltimoAndamento.Descricao } : null),
    (seiData.ProcedimentosRelacionados || []).map((p) => ({ id: p.IdProcedimento, numero: p.ProcedimentoFormatado, tipo: "" })),
    (seiData.ProcedimentosAnexados || []).map((p) => ({ id: p.IdProcedimento, numero: p.ProcedimentoFormatado, tipo: "" })),
    parentStatusMap,
  );

  if (
    syncSemAlteracoes({
      andamentoMudou,
      vinculosMudaram,
      paiFinalizado,
      andamentosNovos: andamentosSync.length > 0,
      concluido,
      statusFinalizado: proc.statusSistema === "finalizado",
    })
  ) {
    await comFilaDeEscrita(() =>
      prisma.process.update({
        where: { id: proc.id },
        data: { sincronizadoEm: new Date() },
      }),
    );
    return { status: "success", mensagem: "Sincronizado. Sem alterações." };
  }

  const dadosPesquisaveis = {
    numeroSei: proc.numeroSei,
    tipo: seiData.TipoProcedimento?.Nome || proc.tipo,
    especificacao: seiData.Especificacao || proc.especificacao,
    assuntos: JSON.stringify(seiData.Assuntos?.map((a) => a.Descricao) || []),
    interessados: JSON.stringify(seiData.Interessados?.map((i) => i.Nome) || []),
    resumoIa: proc.resumoIa,
  };

  const novoStatus = (concluido || paiFinalizado)
    ? "finalizado"
    : (unidadesReais.length > 0 || paiAberto)
      ? "em_andamento"
      : proc.statusSistema === "finalizado" ? "finalizado" : "em_andamento";
  const unidadesParaGravar = JSON.stringify(
    unidadesGravadas(novoStatus, unidadesReais, unidadesDeHistorico(andamentosFinais)),
  );

  await comFilaDeEscrita(() => prisma.process.update({
    where: { id: proc.id },
    data: {
      ...dadosPesquisaveis,
      nivelAcesso: seiData.NivelAcesso || proc.nivelAcesso,
      linkSei: seiData.LinkAcesso || proc.linkSei,
      statusSistema: novoStatus,
      unidadeAtual: unidadeAtualJson(seiData, proc.unidadeAtual),
      unidades: unidadesParaGravar,
      andamentos: andamentosSync.length > 0
        ? JSON.stringify(andamentosSync.map((a) => ({ id: a.IdAndamento, descricao: a.Descricao, dataHora: a.DataHora, usuario: a.Usuario?.Nome || "", unidade: a.Unidade?.Sigla || "" })))
        : proc.andamentos,
      unidadeSincronizacao: unidadesComDados.length > 0 ? JSON.stringify(unidadesComDados.map((id) => ({ id }))) : proc.unidadeSincronizacao,
      procedimentosRelacionados: relacionadosNovos,
      procedimentosAnexados: anexadosNovos,
      ultimoAndamento: seiData.UltimoAndamento ? JSON.stringify({ descricao: seiData.UltimoAndamento.Descricao, dataHora: seiData.UltimoAndamento.DataHora, usuario: seiData.UltimoAndamento.Usuario?.Nome || "", unidade: seiData.UltimoAndamento.Unidade?.Sigla || "" }) : proc.ultimoAndamento,
      buscaNormalizada: montarBuscaNormalizada(dadosPesquisaveis),
      sincronizadoEm: new Date(),
    },
  }));

  return proc.statusSistema !== novoStatus
    ? { status: "success", mensagem: "Sincronizado.", statusAnterior: proc.statusSistema, statusNovo: novoStatus }
    : { status: "success", mensagem: "Sincronizado." };
}

// List processes with pagination, search, and filters
router.get("/", async (req: Request, res: Response) => {
  try {
    const {
      page = "1",
      limit = "10",
      search = "",
      status = "",
      unit = "",
      resumo = "",
      tipo = "",
      nivelAcesso = "",
      dateFrom = "",
      dateTo = "",
      sort = "createdAt",
      dir = "desc",
      distinct = "",
    } = req.query as Record<string, string>;

    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10) || 10));
    const skip = (pageNum - 1) * limitNum;

    // Filtros que o SQL não faz (período por dataAutuacao, resumo desatualizado)
    // viram predicados de ID aplicados na paginação JS. NUNCA como `id in` com
    // milhares de valores: no Prisma 6.19.3 isso quebra o take (devolve mais
    // linhas que o limite — ex.: take 10 → 30 — ver tests/listagem-integracao.test.ts).
    const predicados: ((id: string) => boolean)[] = [];

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";

    const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
    const userUnitSiglas = userUnits.map((u) => u.unitSigla);

    const where: any = {};

    // Busca em duas fases. O texto é indexado em `busca_normalizada` (minúsculas,
    // sem acentos), então o LIKE roda nela e casa "Ministério"/"Ministerio".
    // As condições ficam fora de `where` até o fim: a fase 1 precisa ser contada
    // antes de decidir se cai na fase 2 (OR com ranking por nº de tokens).
    const consultaNormalizada = normalizarBusca(search);
    const tokens = tokenizarBusca(search);
    const condicaoToken = (t: string) => ({
      OR: [
        { buscaNormalizada: { contains: t } },
        // Linha sem coluna indexada (criada fora dos writes normais): cai no
        // LIKE cru dos campos, mantendo o comportamento antigo.
        {
          AND: [
            { buscaNormalizada: null },
            { OR: CAMPOS_BUSCA.map((c) => ({ [c]: { contains: t } })) },
          ],
        },
      ],
    });
    let condicoesTextoFase1: any[] = [];
    let condicaoTextoFase2: any = null;
    if (consultaNormalizada) {
      if (tokens.length === 0) {
        // Consulta curta (ex.: 1 caractere): LIKE cru sobre o texto normalizado.
        condicoesTextoFase1 = [{ buscaNormalizada: { contains: consultaNormalizada } }];
      } else {
        condicoesTextoFase1 = tokens.map(condicaoToken);
        if (tokens.length > 1) condicaoTextoFase2 = { OR: condicoesTextoFase1 };
      }
    }

    if (status && status !== "all") {
      // Frontend normaliza "em_analise" → "em_andamento"; aceita os dois no banco
      where.statusSistema =
        status === "em_andamento"
          ? { in: ["em_andamento", "em_analise"] }
          : status;
    }

    if (unit && unit !== "all") {
      // Aceita una sigla ou lista comma-separated ("SIGLA1,SIGLA2")
      const unitList = unit.split(",").map((s) => s.trim()).filter(Boolean);
      const unitConditions = unitList.flatMap((u) => [
        { unidadeAtual: { contains: `"sigla":"${u}"` } },
        { unidades: { contains: `"sigla":"${u}"` } },
      ]);
      // AND (não OR): unidade restringe o conjunto, não alarga junto com a busca
      where.AND = [...(where.AND || []), { OR: unitConditions }];
    }

    if (resumo === "1") {
      where.AND = [
        ...(where.AND || []),
        { resumoIa: { not: null } },
        { resumoIa: { not: "" } },
      ];
    } else if (resumo === "0") {
      where.resumoIa = null;
    } else if (resumo === "desatualizado") {
      // Resumo gerado ANTES do andamento mais recente do processo. Compara o
      // resumo_gerado_em (epoch ms, UTC) com o andamento mais recente
      // ("DD/MM/YYYY HH:MM:SS", horário local UTC-3 → subtrai 3h).
      //
      // Usa o TOPO do histórico (`andamentos[0]`) em vez de `MAX(json_each)`:
      // `listarAndamentos` grava ordenado do mais recente para o mais antigo
      // (invariante validada no banco: 0 de 11.623 linhas divergem do MAX) e
      // percorrer TODAS as entradas de andamentos custava ~1,2 s — só o topo
      // derruba para ~451 ms com resultado idêntico (mesmos 539 ids).
      const desatualizados = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT p.id
        FROM processes p
        WHERE p.resumo_ia IS NOT NULL
          AND TRIM(p.resumo_ia) <> ''
          AND p.resumo_gerado_em IS NOT NULL
          AND CAST(p.resumo_gerado_em AS INTEGER) <
              CASE WHEN json_valid(p.andamentos)
                    AND length(json_extract(p.andamentos, '$[0].dataHora')) = 19
                   THEN ((julianday(
                           substr(json_extract(p.andamentos, '$[0].dataHora'), 7, 4) || '-' ||
                           substr(json_extract(p.andamentos, '$[0].dataHora'), 4, 2) || '-' ||
                           substr(json_extract(p.andamentos, '$[0].dataHora'), 1, 2) || ' ' ||
                           substr(json_extract(p.andamentos, '$[0].dataHora'), 12, 8)
                         ) - 2440587.5) * 86400 - 10800) * 1000
                   ELSE -1 END
      `;
      const conjuntoDesatualizados = new Set(desatualizados.map((r) => r.id));
      predicados.push((id) => conjuntoDesatualizados.has(id));
    }

    const andamentos = req.query.andamentos as string | undefined;
    const documentos = req.query.documentos as string | undefined;
    aplicarFiltrosAndamentosDocumentos(where, andamentos, documentos);

    if (tipo && tipo !== "all") {
      // Lista separada por vírgula (filtro multi-tipo do frontend) — o backend
      // aplica no servidor para paginação/total corretos em todas as páginas.
      const tipos = tipo.split(",").map((s) => s.trim()).filter(Boolean);
      if (tipos.length === 1) where.tipo = tipos[0];
      else if (tipos.length > 1) where.AND = [...(where.AND || []), { tipo: { in: tipos } }];
    }

    if (nivelAcesso && nivelAcesso !== "all") {
      where.nivelAcesso = nivelAcesso;
    }

    if (dateFrom || dateTo) {
      // Período vira predicado (paginação JS) — `id in` com milhares de ids
      // quebra o take no Prisma (devolve mais linhas que o limite).
      const candidatos = await prisma.process.findMany({
        where: { ...where },
        select: { id: true, dataAutuacao: true },
      });
      const dentro = new Set(
        candidatos
          .filter((p) => dentroDoPeriodo(p.dataAutuacao, dateFrom, dateTo))
          .map((p) => p.id)
      );
      predicados.push((id) => dentro.has(id));
    }

    if (userRole !== "admin") {
      if (userRole === "assistente") {
        if (userUnitSiglas.length === 0) {
          where.id = "__NO_ACCESS__";
        } else {
          const userUnitConditions = userUnitSiglas.map((sigla) => ({
            unidades: { contains: `"sigla":"${sigla}"` },
          }));
          if (where.OR) {
            where.AND = [{ OR: where.OR }, { OR: userUnitConditions }];
            delete where.OR;
          } else {
            where.OR = userUnitConditions;
          }
        }
      }
    }

    // Opções de filtro: tipos distintos do conjunto já filtrado (ACL + filtros).
    // Resposta enxuta — não pagina nem monta os processos.
    if (distinct === "tipo") {
      if (predicados.length > 0) {
        // Período/desatualizado em JS (ver `dentroDoPeriodo` — `id in` grande quebra o Prisma)
        const linhas = await prisma.process.findMany({ where, select: { id: true, tipo: true } });
        const tipos = linhas
          .filter((l) => predicados.every((f) => f(l.id)))
          .map((l) => l.tipo)
          .filter((t): t is string => !!t);
        res.json({ tipos: [...new Set(tipos)].sort() });
        return;
      }
      const grupos = await prisma.process.groupBy({ by: ["tipo"], where, orderBy: { tipo: "asc" } });
      res.json({ tipos: grupos.map((g) => g.tipo).filter((t): t is string => !!t) });
      return;
    }

    const orderBy: any = {};
    const sortField = sort === "numeroSei" ? "numeroSei"
      : sort === "especificacao" ? "especificacao"
      : sort === "dataAutuacao" ? "dataAutuacao"
      : "createdAt";
    orderBy[sortField] = dir === "asc" ? "asc" : "desc";

    // `dataAutuacao` é "DD/MM/YYYY" (texto): a ordenação lexicográfica do
    // SQLite compara o dia primeiro e erra. Para esse campo a ordenação e a
    // paginação são feitas em JS (chave YYYYMMDD); os demais campos ordenam
    // no SQL corretamente.
    const chaveOrdenacao = (v: any): string | number | null => {
      if (v == null) return null;
      if (sortField === "dataAutuacao") {
        const m = String(v).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        return m ? Number(`${m[3]}${m[2]}${m[1]}`) : null;
      }
      return v;
    };

    /** Pagina `whereFinal` respeitando `orderBy` (JS para período/stale/dataAutuacao). */
    const paginaPorWhere = async (whereFinal: any): Promise<{ linhas: any[]; total: number }> => {
      if (predicados.length > 0 || sortField === "dataAutuacao") {
        // Paginação em JS: os predicados (período/desatualizado) e a ordenação
        // de `dataAutuacao` (texto DD/MM/YYYY) não existem no SQL — e um
        // `id in` grande quebra o `take` no Prisma 6.19.3.
        const candidatos: any[] = await prisma.process.findMany({
          where: whereFinal,
          select: { id: true, [sortField]: true },
        });
        const sentido = dir === "asc" ? 1 : -1;
        const filtrados = candidatos
          .filter((c) => predicados.every((f) => f(c.id)))
          .sort((a, b) => {
            const ka = chaveOrdenacao(a[sortField]);
            const kb = chaveOrdenacao(b[sortField]);
            if (ka == null && kb == null) return 0;
            if (ka == null) return 1; // sem chave sempre no fim
            if (kb == null) return -1;
            return ka < kb ? -sentido : ka > kb ? sentido : 0;
          });
        const paginaIds = filtrados.slice(skip, skip + limitNum).map((c) => c.id);
        const linhas = await prisma.process.findMany({
          where: { id: { in: paginaIds } },
          include: { tags: { include: { tag: true } } },
        });
        const porId = new Map(linhas.map((l) => [l.id, l]));
        return {
          linhas: paginaIds.map((id) => porId.get(id)).filter(Boolean),
          total: filtrados.length,
        };
      }
      const [linhas, total] = await Promise.all([
        prisma.process.findMany({
          where: whereFinal,
          orderBy,
          skip,
          take: limitNum,
          include: { tags: { include: { tag: true } } },
        }),
        prisma.process.count({ where: whereFinal }),
      ]);
      return { linhas, total };
    };

    // where + condições de texto (fase 1 = TODOS os tokens; fase 2 = QUALQUER token)
    const aplicarTexto = (condicoes: any[]) =>
      condicoes.length === 0
        ? where
        : { ...where, AND: [...(where.AND || []), ...condicoes] };

    let processes: any[] = [];
    let total = 0;
    let buscaAmpliada = false;

    if (condicaoTextoFase2) {
      const whereFase1 = aplicarTexto(condicoesTextoFase1);
      const totalFase1 = await prisma.process.count({ where: whereFase1 });

      if (totalFase1 > 0) {
        const r = await paginaPorWhere(whereFase1);
        processes = r.linhas;
        total = r.total;
      } else {
        // Fase 2: nenhum processo tem TODOS os tokens → relaxa para QUALQUER
        // token e ordena por nº de tokens encontrados (desempate no orderBy).
        buscaAmpliada = true;
        const minTokens = Math.ceil(tokens.length / 2);
        const candidatos: any[] = await prisma.process.findMany({
          where: aplicarTexto([condicaoTextoFase2]),
          select: { id: true, buscaNormalizada: true, [sortField]: true },
        });
        const pontuados = candidatos
          .filter((c) => predicados.every((f) => f(c.id)))
          .map((c) => ({
            id: c.id,
            score: tokens.filter((t) => (c.buscaNormalizada || "").includes(t)).length,
            valor: chaveOrdenacao(c[sortField]),
          }))
          .filter((x) => x.score >= minTokens);
        const sentido = dir === "asc" ? 1 : -1;
        pontuados.sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          const av = a.valor;
          const bv = b.valor;
          if (av == null && bv == null) return 0;
          if (av == null) return 1;
          if (bv == null) return -1;
          return av < bv ? -sentido : av > bv ? sentido : 0;
        });
        total = pontuados.length;
        const paginaIds = pontuados.slice(skip, skip + limitNum).map((x) => x.id);
        const linhas = await prisma.process.findMany({
          where: { id: { in: paginaIds } },
          include: { tags: { include: { tag: true } } },
        });
        const porId = new Map(linhas.map((l) => [l.id, l]));
        processes = paginaIds.map((id) => porId.get(id)).filter(Boolean);
      }
    } else {
      const whereFinal = aplicarTexto(condicoesTextoFase1);
      const r = await paginaPorWhere(whereFinal);
      processes = r.linhas;
      total = r.total;
    }

    const formatted = processes.map((p) => {
      const full: any = {
        ...p,
        assuntos: JSON.parse(p.assuntos || "[]"),
        interessados: JSON.parse(p.interessados || "[]"),
        unidadeAtual: p.unidadeAtual ? JSON.parse(p.unidadeAtual) : null,
        unidades: JSON.parse(p.unidades || "[]"),
        andamentos: JSON.parse(p.andamentos || "[]"),
        procedimentosRelacionados: JSON.parse(p.procedimentosRelacionados || "[]"),
        procedimentosAnexados: JSON.parse(p.procedimentosAnexados || "[]"),
        ultimoAndamento: p.ultimoAndamento ? JSON.parse(p.ultimoAndamento) : null,
        tags: p.tags.map((pt: any) => pt.tag),
      };
      delete full.buscaNormalizada;
      return full;
    });

    res.json({
      processes: formatted,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        totalPages: Math.ceil(total / limitNum),
      },
      buscaAmpliada,
    });
  } catch (error) {
    console.error("[PROCESSES] List error:", error);
    res.status(500).json({ error: "Erro ao listar processos." });
  }
});

// List stalled processes (em_andamento with no recent activity)
router.get("/parados", async (req: Request, res: Response) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";
    const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
    const userUnitSiglas = userUnits.map((u) => u.unitSigla);

    const where: any = { statusSistema: "em_andamento" };

    if (userRole === "assistente") {
      if (userUnitSiglas.length === 0) {
        return res.json({ processes: [] });
      }
      where.OR = userUnitSiglas.map((sigla) => ({
        unidades: { contains: `"sigla":"${sigla}"` },
      }));
    }

    const processes = await prisma.process.findMany({
      where,
      // select enxuto: a página de parados não usa resumoIa/assuntos/
      // interessados/procedimentos (as colunas mais gordas depois de andamentos)
      select: {
        id: true,
        numeroSei: true,
        especificacao: true,
        dataAutuacao: true,
        nivelAcesso: true,
        unidadeAtual: true,
        unidades: true,
        andamentos: true,
        tags: { include: { tag: true } },
      },
    });

    // Exclui processos anexados a outro (filhos) — o processo pai é quem recebe novos andamentos
    const allAnexados = await prisma.process.findMany({
      select: { procedimentosAnexados: true },
    });
    const filhos = new Set<string>();
    for (const p of allAnexados) {
      try {
        const anexados = JSON.parse(p.procedimentosAnexados || "[]");
        for (const a of anexados) {
          if (a?.numero) filhos.add(a.numero);
        }
      } catch { /* ignora JSON inválido */ }
    }

    const now = Date.now();

    function parseDataHora(v: string): Date | null {
      if (!v) return null;
      // DD/MM/YYYY HH:mm:ss or DD/MM/YYYY
      const br = v.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
      if (br) {
        const d = new Date(`${br[3]}-${br[2]}-${br[1]}T${br[4] || '00'}:${br[5] || '00'}:${br[6] || '00'}`);
        return isNaN(d.getTime()) ? null : d;
      }
      // ISO format
      const iso = new Date(v);
      return isNaN(iso.getTime()) ? null : iso;
    }

    const stalled = processes
      .map((p) => {
        const andamentos = JSON.parse(p.andamentos || "[]");
        let lastActivity: Date | null = null;
        if (andamentos.length > 0) {
          const sorted = [...andamentos].sort((a: any, b: any) => {
            const da = parseDataHora(a.dataHora)?.getTime() ?? 0;
            const db = parseDataHora(b.dataHora)?.getTime() ?? 0;
            return db - da;
          });
          lastActivity = parseDataHora(sorted[0].dataHora);
        }
        const diasParado = lastActivity
          ? Math.max(0, Math.floor((now - lastActivity.getTime()) / (1000 * 60 * 60 * 24)))
          : null;
        return {
          id: p.id,
          numeroSei: p.numeroSei,
          especificacao: p.especificacao,
          dataAutuacao: p.dataAutuacao,
          nivelAcesso: p.nivelAcesso,
          unidadeAtual: JSON.parse(p.unidadeAtual || "{}"),
          unidades: JSON.parse(p.unidades || "[]"),
          tags: p.tags.map((t) => ({ id: t.tag.id, name: t.tag.name, color: t.tag.color })),
          ultimoAndamento: andamentos.length > 0 ? andamentos[0] : null,
          diasParado,
          ultimaAtividade: lastActivity ? lastActivity.toISOString() : null,
        };
      })
      .filter((p) => p.diasParado !== null && !filhos.has(p.numeroSei))
      .sort((a, b) => (b.diasParado ?? 0) - (a.diasParado ?? 0));

    res.json({ processes: stalled });
  } catch (error: any) {
    console.error("[PROCESSES] Stalled list error:", error);
    res.status(500).json({ error: "Erro ao listar processos parados." });
  }
});

/**
 * Agregados da página inicial (KPIs, top unidades/tipos, recentes, série
 * diária e parados) em DUAS consultas esbeltas — o Dashboard baixava todos os
 * processos em páginas de 500 (~57 MB, ~16 s) a cada carga/troca de aba.
 */
router.get("/resumo-geral", async (req: Request, res: Response) => {
  try {
    const { dateFrom = "", dateTo = "" } = req.query as Record<string, string>;

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";
    const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
    const userUnitSiglas = userUnits.map((u) => u.unitSigla);

    if (userRole === "assistente" && userUnitSiglas.length === 0) {
      res.json({
        total: 0, emAndamento: 0, finalizados: 0, comResumo: 0, semResumo: 0, parados: 0,
        porUnidade: [], porTipo: [], recentes: [],
        evolucao: { autuacoes: {}, finais: {} },
      });
      return;
    }

    // Gate de período em SQL — espelho EXATO de `dentroDoPeriodo` (100% das
    // linhas são DD/MM/YYYY, validado no banco). Sem o gate, o SQLite varre as
    // páginas largas de `andamentos`/`resumo_ia` das ~11,6 mil linhas à toa
    // (banco de 197 MB); o filtro de período continua sendo decidido em JS.
    const isoOk = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
    const isoKey = "(substr(data_autuacao,7,4)||'-'||substr(data_autuacao,4,2)||'-'||substr(data_autuacao,1,2))";
    let condPeriodo = "";
    if (dateFrom && isoOk(dateFrom)) condPeriodo += ` AND ${isoKey} >= '${dateFrom}'`;
    if (dateTo && isoOk(dateTo)) condPeriodo += ` AND ${isoKey} <= '${dateTo}'`;

    // Q1: linhas esbeltas do período — sem resumoIa/andamentos inteiros
    let sql = `
      SELECT id, numero_sei AS numeroSei, tipo, especificacao,
             data_autuacao AS dataAutuacao, status_sistema AS statusSistema,
             created_at AS createdAt, unidades, unidade_atual AS unidadeAtual,
             json_extract(andamentos, '$[0].dataHora') AS topoDataHora,
             json_extract(ultimo_andamento, '$.dataHora') AS campoUltimo,
             (resumo_ia IS NOT NULL AND TRIM(resumo_ia) <> '') AS temResumo
      FROM processes WHERE 1=1${condPeriodo}`;
    const params: string[] = [];
    if (userRole === "assistente") {
      sql += ` AND (${userUnitSiglas.map(() => `unidades LIKE ?`).join(" OR ")})`;
      for (const sigla of userUnitSiglas) params.push(`%"sigla":"${sigla}"%`);
    }
    const rows = await prisma.$queryRawUnsafe(sql, ...params) as any[];

    // Q2: parados GLOBAL (sem período), MESMO critério da rota /parados:
    // em_andamento + com histórico + não-filho (anexado por alguém) — feito
    // como COUNT(*) em SQL para não transferir as linhas largas.
    let sqlParados = `
      SELECT COUNT(*) AS n FROM processes p
      WHERE p.status_sistema = 'em_andamento'
        AND json_extract(p.andamentos, '$[0].dataHora') IS NOT NULL
        AND p.numero_sei NOT IN (
          SELECT json_extract(j.value, '$.numero') FROM processes p2, json_each(p2.procedimentos_anexados) AS j
          WHERE p2.procedimentos_anexados LIKE '[{%' AND json_extract(j.value, '$.numero') IS NOT NULL
        )`;
    const paramsParados: string[] = [];
    if (userRole === "assistente") {
      sqlParados += ` AND (${userUnitSiglas.map(() => `p.unidades LIKE ?`).join(" OR ")})`;
      for (const sigla of userUnitSiglas) paramsParados.push(`%"sigla":"${sigla}"%`);
    }
    const paradosRow = await prisma.$queryRawUnsafe(sqlParados, ...paramsParados) as any[];
    const parados = Number(paradosRow?.[0]?.n ?? 0);

    const ts = (v: any) => {
      const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Date.parse(String(v));
      return Number.isFinite(n) ? n : 0;
    };
    // Espelho do `dayKey` do Dashboard: "DD/MM/YYYY", ISO ou data por fallback.
    const diaBr = (v: string | null | undefined): string | null => {
      if (!v) return null;
      const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(v);
      if (br) return `${br[3]}-${br[2]}-${br[1]}`;
      const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
      if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
      const t = Date.parse(v);
      return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
    };

    let total = 0, emAndamento = 0, finalizados = 0, comResumo = 0;
    const porUnidade = new Map<string, number>();
    const porTipo = new Map<string, number>();
    const autuacoes = new Map<string, number>();
    const finais = new Map<string, number>();
    const recentes: { id: string; numeroSei: string; especificacao: string | null; statusSistema: string; sigla: string | null; ts: number }[] = [];

    for (const r of rows) {
      // `parados` já veio pronto da Q2 (contagem global); aqui só o do período.
      if ((dateFrom || dateTo) && !dentroDoPeriodo(r.dataAutuacao, dateFrom, dateTo)) continue;
      total++;
      // `mapStatus` do frontend: tudo que não é finalizado conta como em andamento
      const ehFinalizado = r.statusSistema === "finalizado";
      if (ehFinalizado) finalizados++;
      else emAndamento++;
      if (r.temResumo) comResumo++;

      if (!ehFinalizado) {
        try {
          const us = JSON.parse(r.unidades || "[]");
          if (us.length > 0) {
            for (const u of us) {
              const s = (u?.sigla || "").trim();
              if (s) porUnidade.set(s, (porUnidade.get(s) || 0) + 1);
            }
          } else if (r.unidadeAtual) {
            // igual ao Dashboard antigo: sem unidades, usa unidadeAtual
            const ua = JSON.parse(r.unidadeAtual);
            const s = (ua?.sigla || "").trim();
            if (s) porUnidade.set(s, (porUnidade.get(s) || 0) + 1);
          }
        } catch { /* ignore */ }
      }

      const tipo = r.tipo || "Não informado";
      porTipo.set(tipo, (porTipo.get(tipo) || 0) + 1);

      const ka = diaBr(r.dataAutuacao);
      if (ka) autuacoes.set(ka, (autuacoes.get(ka) || 0) + 1);

      if (ehFinalizado) {
        const kf = diaBr(r.topoDataHora) || diaBr(r.campoUltimo);
        if (kf) finais.set(kf, (finais.get(kf) || 0) + 1);
      }

      recentes.push({
        id: r.id,
        numeroSei: r.numeroSei,
        especificacao: r.especificacao,
        statusSistema: r.statusSistema,
        sigla: primeiraSigla(r.unidades),
        ts: ts(r.createdAt) || 0,
      });
    }

    const ordenar = (m: Map<string, number>) =>
      Array.from(m.entries())
        .map(([name, value]) => ({ name, value }))
        .sort((a, b) => b.value - a.value);

    res.json({
      total,
      emAndamento,
      finalizados,
      comResumo,
      semResumo: total - comResumo,
      parados,
      porUnidade: ordenar(porUnidade).slice(0, 10),
      porTipo: ordenar(porTipo).slice(0, 10),
      recentes: recentes
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 5)
        .map(({ ts: _ts, ...r }) => r),
      evolucao: { autuacoes: Object.fromEntries(autuacoes), finais: Object.fromEntries(finais) },
    });
  } catch (error) {
    console.error("[PROCESSES] Resumo geral error:", error);
    res.status(500).json({ error: "Erro ao montar o resumo geral." });
  }
});

/** Primeira sigla das unidades (para os recentes do Dashboard). */
function primeiraSigla(unidadesJson: string | null): string | null {
  try {
    const us = JSON.parse(unidadesJson || "[]");
    return us[0]?.sigla || null;
  } catch {
    return null;
  }
}

// Get process details
router.get("/:id", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({
      where: { id: req.params.id },
      include: {
        tags: { include: { tag: true } },
        annotations: { orderBy: { createdAt: "desc" } },
      },
    });

    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";

    if (userRole !== "admin") {
      const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
      const userUnitSiglas = userUnits.map((u) => u.unitSigla);

      const processUnidades = JSON.parse(process.unidades || "[]");
      const processUnidadeAtual = process.unidadeAtual ? JSON.parse(process.unidadeAtual) : null;
      const allProcessSiglas = [
        ...processUnidades.map((u: any) => u.sigla),
        ...(processUnidadeAtual?.sigla ? [processUnidadeAtual.sigla] : []),
      ];
      const isInUserUnits = allProcessSiglas.some((s: string) => userUnitSiglas.includes(s));

      if (userRole === "assistente") {
        if (!isInUserUnits) {
          res.status(403).json({ error: "Acesso negado a este processo." });
          return;
        }
      }
    }

    res.json({
      ...process,
      assuntos: JSON.parse(process.assuntos || "[]"),
      interessados: JSON.parse(process.interessados || "[]"),
      unidadeAtual: process.unidadeAtual ? JSON.parse(process.unidadeAtual) : null,
      unidades: JSON.parse(process.unidades || "[]"),
      andamentos: JSON.parse(process.andamentos || "[]"),
      procedimentosRelacionados: JSON.parse(process.procedimentosRelacionados || "[]"),
      procedimentosAnexados: JSON.parse(process.procedimentosAnexados || "[]"),
      ultimoAndamento: process.ultimoAndamento ? JSON.parse(process.ultimoAndamento) : null,
      tags: process.tags.map((pt) => pt.tag),
    });
  } catch (error) {
    console.error("[PROCESSES] Get error:", error);
    res.status(500).json({ error: "Erro ao buscar processo." });
  }
});

// List all andamentos (movements) of a process from SEI
router.get("/:id/andamentos", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    let unidades;
    try {
      unidades = await listarUnidades();
    } catch {
      res.status(500).json({ error: "Erro ao listar unidades do SEI." });
      return;
    }

    if (unidades.length === 0) {
      res.json({ andamentos: [] });
      return;
    }

    const { andamentos } = await listarAndamentos(process.numeroSei, unidades);
    res.json({ andamentos });
  } catch (error: any) {
    console.error("[ANDAMENTOS] List error:", error);
    res.status(500).json({ error: "Erro ao listar andamentos." });
  }
});

// Find processes that have THIS process as annexed (reverse relationship)
router.get("/:id/pais", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { userRole, userUnitSiglas, acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const allProcesses = await prisma.process.findMany({
      select: {
        id: true,
        numeroSei: true,
        tipo: true,
        statusSistema: true,
        procedimentosAnexados: true,
        nivelAcesso: true,
        unidades: true,
        unidadeAtual: true,
      },
    });

    const pais = allProcesses.filter((p) => {
      if (p.id === process.id) return false;
      try {
        const anexados = JSON.parse(p.procedimentosAnexados || "[]");
        return anexados.some((a: any) => a.numero === process.numeroSei);
      } catch {
        return false;
      }
    });

    // Assistente só vê os pais que ele próprio acessaria (mesma regra do
    // detalhe) — antes qualquer número de processo pai era exposto.
    const paisVisiveis =
      userRole === "admin" || userRole === "analista"
        ? pais
        : pais.filter((p) => verificarAcessoProcesso(p, userRole, userUnitSiglas).permitido);

    // Fonte única: vínculos atuais do pai (procedimentos_anexados). Nada é
    // derivado dos andamentos do filho — "Anexado ao processo X" é histórico e
    // o processo pode ter sido desanexado depois (ex.: anexado por engano).
    res.json({
      pais: paisVisiveis.map((p) => ({ id: p.id, numero: p.numeroSei, tipo: p.tipo, statusSistema: p.statusSistema })),
    });
  } catch (error: any) {
    console.error("[PAIS] List error:", error);
    res.status(500).json({ error: "Erro ao buscar processos pai." });
  }
});

// Create process manually
router.post("/", async (req: Request, res: Response) => {
  try {
    const numeroSei = typeof req.body.numeroSei === "string" ? req.body.numeroSei.trim() : "";
    if (!numeroSei) {
      res.status(400).json({ error: "Número do processo é obrigatório." });
      return;
    }

    // Formato SEI validado antes de qualquer consulta SOAP: o número é
    // interpolado no envelope XML do SEI — uma string livre permitiria injeção
    // XML na requisição autenticada por credencial de serviço.
    if (!ehNumeroSeiValido(numeroSei)) {
      res.status(400).json({ error: "Número do processo inválido. Formato esperado: 00.00.000000000-0." });
      return;
    }

    const existing = await prisma.process.findUnique({ where: { numeroSei } });
    if (existing) {
      res.status(409).json({ error: "Processo já cadastrado." });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";

    const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
    const userUnitSiglas = userUnits.map((u) => u.unitSigla);

    let seiData;
    try {
      seiData = await consultarProcedimento(numeroSei);
    } catch (seiError: any) {
      res.status(422).json({ error: `Erro ao consultar SEI: ${seiError.message}` });
      return;
    }

    const unidades = (seiData.UnidadesProcedimentoAberto || []).map((u) => ({
      id: u.Unidade.IdUnidade,
      sigla: u.Unidade.Sigla,
      descricao: u.Unidade.Descricao,
    }));

    if (userRole !== "admin") {
      const hasAccess = unidades.some((u) => userUnitSiglas.includes(u.sigla));
      if (!hasAccess) {
        res.status(403).json({ error: "Processo não encontrado nas suas unidades vinculadas." });
        return;
      }
    }

    // Busca andamentos: unidades abertas ou cascata completa (para processos finalizados)
    let andamentosData: any[] = [];
    const unidadesParaBuscar = unidades.length > 0
      ? unidades.map((u) => ({ IdUnidade: u.id, Sigla: u.sigla, Descricao: u.descricao }))
      : montarUnidadesParaBusca(null, [], await listarUnidades().catch(() => []));
    try {
      andamentosData = (await listarAndamentos(numeroSei, unidadesParaBuscar)).andamentos;
    } catch {
      // Falha ao buscar andamentos não impede o cadastro
    }

    // Detecta se processo está concluído
    const relatedNumeros = (seiData.ProcedimentosRelacionados || []).map((p) => p.ProcedimentoFormatado);
    const anexadosNumeros = (seiData.ProcedimentosAnexados || []).map((p) => p.ProcedimentoFormatado);
    const soRelacionados = relatedNumeros.filter((n) => !anexadosNumeros.includes(n));

    const parentStatusMap = new Map<string, string>();
    if (soRelacionados.length > 0) {
      const parents = await prisma.process.findMany({ where: { numeroSei: { in: soRelacionados } }, select: { numeroSei: true, statusSistema: true } });
      for (const p of parents) parentStatusMap.set(p.numeroSei, p.statusSistema);
    }

    const concluido = isProcessoConcluido(
      unidades,
      seiData.UltimoAndamento ? { descricao: seiData.UltimoAndamento.Descricao } : null,
      (seiData.ProcedimentosRelacionados || []).map((p) => ({ id: p.IdProcedimento, numero: p.ProcedimentoFormatado, tipo: "" })),
      (seiData.ProcedimentosAnexados || []).map((p) => ({ id: p.IdProcedimento, numero: p.ProcedimentoFormatado, tipo: "" })),
      parentStatusMap,
    );

    // Herança reversa: processos finalizados que anexaram este processo
    let paiFinalizado = false;
    if (!concluido) {
      const finalizedProcs = await prisma.process.findMany({
        where: { statusSistema: "finalizado" },
        select: { procedimentosAnexados: true },
      });
      for (const other of finalizedProcs) {
        try {
          const anexados = JSON.parse(other.procedimentosAnexados || "[]");
          if (anexados.some((a: any) => a.numero === numeroSei)) {
            paiFinalizado = true;
            break;
          }
        } catch { /* ignore */ }
      }
    }

    const dadosPesquisaveis = {
      numeroSei,
      tipo: seiData.TipoProcedimento?.Nome || null,
      especificacao: seiData.Especificacao || null,
      assuntos: JSON.stringify(seiData.Assuntos?.map((a) => a.Descricao) || []),
      interessados: JSON.stringify(seiData.Interessados?.map((i) => i.Nome) || []),
      resumoIa: null,
    };

    const processo = await comFilaDeEscrita(() => prisma.process.create({
      data: {
        ...dadosPesquisaveis,
        dataAutuacao: seiData.DataAutuacao || null,
        nivelAcesso: seiData.NivelAcesso || null,
        linkSei: seiData.LinkAcesso || null,
        statusSistema: (concluido || paiFinalizado) ? "finalizado" : "em_andamento",
        unidadeAtual: unidadeAtualJson(seiData),
        unidades: JSON.stringify(unidades.length > 0 ? unidades : unidadesDeHistorico(andamentosData)),
        andamentos: JSON.stringify(andamentosData.map((a) => ({
          id: a.IdAndamento,
          descricao: a.Descricao,
          dataHora: a.DataHora,
          usuario: a.Usuario?.Nome || "",
          unidade: a.Unidade?.Sigla || "",
        }))),
        procedimentosRelacionados: JSON.stringify((seiData.ProcedimentosRelacionados || []).map((p) => ({
          id: p.IdProcedimento,
          numero: p.ProcedimentoFormatado,
          tipo: p.TipoProcedimento?.Nome || "",
        }))),
        procedimentosAnexados: JSON.stringify((seiData.ProcedimentosAnexados || []).map((p) => ({
          id: p.IdProcedimento,
          numero: p.ProcedimentoFormatado,
          tipo: p.TipoProcedimento?.Nome || "",
        }))),
        ultimoAndamento: seiData.UltimoAndamento ? JSON.stringify({
          descricao: seiData.UltimoAndamento.Descricao,
          dataHora: seiData.UltimoAndamento.DataHora,
          usuario: seiData.UltimoAndamento.Usuario?.Nome || "",
          unidade: seiData.UltimoAndamento.Unidade?.Sigla || "",
        }) : null,
        buscaNormalizada: montarBuscaNormalizada(dadosPesquisaveis),
        sincronizadoEm: new Date(),
      },
    }));

    await prisma.syncLog.create({
      data: {
        processId: processo.id,
        numeroSei,
        userId: req.user!.userId,
        tipo: "manual",
        status: "success",
        mensagem: "Processo cadastrado com sucesso via SEI.",
      },
    });

    await registrarAuditoria(req, "cadastrar processo", numeroSei, "cadastro manual via consulta ao SEI");

    // Resposta no MESMO formato das demais leituras (JSONs parseados + tags) —
    // o registro bruto do Prisma devolvia assuntos/andamentos como string.
    const full = await prisma.process.findUnique({
      where: { id: processo.id },
      include: { tags: { include: { tag: true } } },
    });
    res.status(201).json({
      ...full!,
      assuntos: JSON.parse(full!.assuntos || "[]"),
      interessados: JSON.parse(full!.interessados || "[]"),
      unidadeAtual: full!.unidadeAtual ? JSON.parse(full!.unidadeAtual) : null,
      unidades: JSON.parse(full!.unidades || "[]"),
      andamentos: JSON.parse(full!.andamentos || "[]"),
      procedimentosRelacionados: JSON.parse(full!.procedimentosRelacionados || "[]"),
      procedimentosAnexados: JSON.parse(full!.procedimentosAnexados || "[]"),
      ultimoAndamento: full!.ultimoAndamento ? JSON.parse(full!.ultimoAndamento) : null,
      tags: full!.tags.map((pt: any) => pt.tag),
    });
  } catch (error) {
    console.error("[PROCESSES] Create error:", error);
    res.status(500).json({ error: "Erro ao cadastrar processo." });
  }
});

// Batch sync with concurrency limit
router.post("/sincronizar-lote", async (req: Request, res: Response) => {
  try {
    const { ids } = req.body;
    if (!Array.isArray(ids) || ids.length === 0) {
      res.status(400).json({ error: "Lista de IDs é obrigatória." });
      return;
    }
    // Deduplica: o mesmo id duas vezes rodaria dois syncs do mesmo processo
    // em paralelo (perda de atualização) e contaria duas vezes no total.
    const idsUnicos = [...new Set(ids.filter((i: unknown): i is string => typeof i === "string" && i.trim() !== ""))];
    if (idsUnicos.length === 0) {
      res.status(400).json({ error: "Lista de IDs é obrigatória." });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });
    const userRole = user?.role || "assistente";
    const isAdmin = userRole === "admin";
    const userUnits = await prisma.userUnit.findMany({ where: { userId: req.user!.userId } });
    const userUnitSiglas = userUnits.map((u) => u.unitSigla);

    let todasUnidades: any[] = [];
    try { todasUnidades = await listarUnidades(); } catch { /* ignore */ }

    const CONCURRENCY = 5;
    const results: (SyncResult & { id: string })[] = [];

    for (let i = 0; i < idsUnicos.length; i += CONCURRENCY) {
      const lote = idsUnicos.slice(i, i + CONCURRENCY);
      const resultadosLote = await Promise.all(lote.map(async (id: string): Promise<SyncResult & { id: string }> => {
        try {
          const proc = await prisma.process.findUnique({ where: { id } });
          if (!proc) return { id, status: "error", mensagem: "Processo não encontrado." };
          if (proc.statusSistema === "finalizado" && !isAdmin) {
            return { id, status: "skipped", mensagem: "Processo já finalizado." };
          }
          if (!isAdmin) {
            const acesso = verificarAcessoProcesso(proc, userRole, userUnitSiglas);
            if (!acesso.permitido) {
              return { id, status: "skipped", mensagem: acesso.motivo || "Acesso negado." };
            }
          }
          const result = await syncProcesso(id);
          return { id, ...result };
        } catch (erro: any) {
          // Uma falha isolada (ex.: timeout P1008 de um update) NÃO derruba o
          // lote inteiro: vira "falha" contada e os demais processos seguem.
          return { id, status: "error", mensagem: erro?.message || "Erro na sincronização." };
        }
      }));
      results.push(...resultadosLote);
    }

    // Contagem do lote para o usuário: acertos/erros/pulados já vinham por
    // id; as transições de status usam os campos devolvidos pelo próprio
    // sync (status antes/depois já em memória — nenhuma consulta extra,
    // custo zero de performance).
    const resumo = { sincronizados: 0, pulados: 0, falhas: 0, reabertos: 0, finalizados: 0 };
    for (const r of results) {
      if (r.status === "error") resumo.falhas++;
      else if (r.status === "skipped") resumo.pulados++;
      else resumo.sincronizados++;
      if (r.statusAnterior && r.statusNovo && r.statusAnterior !== r.statusNovo) {
        if (r.statusNovo === "finalizado") resumo.finalizados++;
        else resumo.reabertos++;
      }
    }

    res.json({ results, total: idsUnicos.length, resumo });
  } catch (error) {
    console.error("[PROCESSES] Batch sync error:", error);
    res.status(500).json({ error: "Erro na sincronização em lote." });
  }
});

/**
 * Registra exportações/downloads para a auditoria (PDF de panorama de um
 * processo e arquivos de relatório). Não altera dados — apenas registra.
 */
router.post("/exportacoes", async (req: Request, res: Response) => {
  try {
    const { escopo, processoId, detalhe } = req.body || {};

    if (escopo === "processo") {
      if (!processoId || typeof processoId !== "string") {
        res.status(400).json({ error: "processoId é obrigatório para escopo 'processo'." });
        return;
      }
      const process = await prisma.process.findUnique({ where: { id: processoId } });
      if (!process) {
        res.status(404).json({ error: "Processo não encontrado." });
        return;
      }
      const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
      if (!acesso.permitido) {
        res.status(403).json({ error: acesso.motivo || "Acesso negado." });
        return;
      }
      await registrarAuditoria(req, "exportar processo", process.numeroSei, detalhe || "PDF panorama geral");
    } else if (escopo === "relatorio") {
      await registrarAuditoria(req, "exportar relatório", String(detalhe || "relatório"));
    } else {
      res.status(400).json({ error: "escopo deve ser 'processo' ou 'relatorio'." });
      return;
    }

    res.json({ ok: true });
  } catch (error: any) {
    console.error("[EXPORTACOES] Create error:", error);
    res.status(500).json({ error: "Erro ao registrar exportação." });
  }
});

// Sync with SEI
router.post("/:id/sincronizar", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { userRole, userUnitSiglas, acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }
    if (process.statusSistema === "finalizado" && userRole !== "admin") {
      res.status(403).json({ error: "Somente administradores podem sincronizar processos finalizados." });
      return;
    }

    // Sync individual = clique do usuário → busca o histórico sempre (fresco).
    const result = await syncProcesso(req.params.id, { forcarHistorico: true });

    await prisma.syncLog.create({
      data: {
        processId: process.id,
        numeroSei: process.numeroSei,
        userId: req.user!.userId,
        tipo: "manual",
        status: result.status === "error" ? "error" : "success",
        mensagem: result.status === "error"
          ? `Erro ao sincronizar: ${result.mensagem}`
          : `Sincronização manual concluída. 1 processo sincronizado.`,
      },
    });

    if (result.status === "error") {
      res.status(422).json({ error: result.mensagem });
      return;
    }

    const full = await prisma.process.findUnique({
      where: { id: process.id },
      include: { tags: { include: { tag: true } } },
    });

    res.json({
      ...full!,
      assuntos: JSON.parse(full!.assuntos || "[]"),
      interessados: JSON.parse(full!.interessados || "[]"),
      unidadeAtual: full!.unidadeAtual ? JSON.parse(full!.unidadeAtual) : null,
      unidades: JSON.parse(full!.unidades || "[]"),
      andamentos: JSON.parse(full!.andamentos || "[]"),
      procedimentosRelacionados: JSON.parse(full!.procedimentosRelacionados || "[]"),
      procedimentosAnexados: JSON.parse(full!.procedimentosAnexados || "[]"),
      ultimoAndamento: full!.ultimoAndamento ? JSON.parse(full!.ultimoAndamento) : null,
        tags: full!.tags.map((pt) => pt.tag),
      });
  } catch (error) {
    console.error("[PROCESSES] Sync error:", error);
    res.status(500).json({ error: "Erro ao sincronizar com SEI." });
  }
});

// Update process (status, tags)
router.put("/:id", async (req: Request, res: Response) => {
  try {
    const { statusSistema, tagIds } = req.body;

    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const updateData: any = {};
    const mudancas: string[] = [];
    if (statusSistema && !["em_andamento", "finalizado", "em_analise"].includes(statusSistema)) {
      res.status(400).json({ error: "Status inválido. Use 'em_andamento' ou 'finalizado'." });
      return;
    }
    if (statusSistema && statusSistema !== process.statusSistema) {
      updateData.statusSistema = statusSistema;
      mudancas.push(`status: ${process.statusSistema} → ${statusSistema}`);
    }

    const updated = await comFilaDeEscrita(() => prisma.process.update({
      where: { id: req.params.id },
      data: updateData,
    }));

    if (tagIds !== undefined) {
      const validacao = normalizarTagIds(tagIds);
      if (!validacao.ok) {
        res.status(400).json({ error: validacao.erro });
        return;
      }
      if (validacao.ids.length > 0) {
        const existentes = await prisma.tag.count({ where: { id: { in: validacao.ids } } });
        if (existentes !== validacao.ids.length) {
          res.status(400).json({ error: "Uma ou mais tags não existem." });
          return;
        }
      }
      // Transação: erro no meio do caminho não apaga as tags antigas
      // (deleteMany + createMany atômicos).
      await prisma.$transaction([
        prisma.processTag.deleteMany({ where: { processId: process.id } }),
        ...(validacao.ids.length > 0
          ? [
              prisma.processTag.createMany({
                data: validacao.ids.map((tagId) => ({ processId: process.id, tagId })),
              }),
            ]
          : []),
      ]);
      mudancas.push(`tags: ${validacao.ids.length} definida(s)`);
    }

    if (mudancas.length > 0) {
      await registrarAuditoria(req, "atualizar processo", process.numeroSei, mudancas.join(" · "));
    }

    const full = await prisma.process.findUnique({
      where: { id: req.params.id },
      include: { tags: { include: { tag: true } } },
    });

    res.json({
      ...full!,
      assuntos: JSON.parse(full!.assuntos || "[]"),
      interessados: JSON.parse(full!.interessados || "[]"),
      unidadeAtual: full!.unidadeAtual ? JSON.parse(full!.unidadeAtual) : null,
      unidades: JSON.parse(full!.unidades || "[]"),
      andamentos: JSON.parse(full!.andamentos || "[]"),
      procedimentosRelacionados: JSON.parse(full!.procedimentosRelacionados || "[]"),
      procedimentosAnexados: JSON.parse(full!.procedimentosAnexados || "[]"),
      ultimoAndamento: full!.ultimoAndamento ? JSON.parse(full!.ultimoAndamento) : null,
      tags: full!.tags.map((pt) => pt.tag),
    });
  } catch (error) {
    console.error("[PROCESSES] Update error:", error);
    res.status(500).json({ error: "Erro ao atualizar processo." });
  }
});

// Delete process
router.delete("/:id", async (req: Request, res: Response) => {
  try {
    if (req.user!.role !== "admin") {
      res.status(403).json({ error: "Apenas administradores podem excluir processos." });
      return;
    }

    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    await comFilaDeEscrita(() => prisma.process.delete({ where: { id: req.params.id } }));
    await registrarAuditoria(req, "excluir processo", process.numeroSei, `status anterior: ${process.statusSistema}`);
    res.json({ message: "Processo excluído com sucesso." });
  } catch (error) {
    console.error("[PROCESSES] Delete error:", error);
    res.status(500).json({ error: "Erro ao excluir processo." });
  }
});

// Save AI summary to process
router.post("/:id/resumo/save", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const { resumo, textoFonte } = req.body;
    if (!resumo || typeof resumo !== "string" || !resumo.trim()) {
      res.status(400).json({ error: "Resumo não fornecido." });
      return;
    }

    if (textoFonte !== undefined && textoFonte !== null && typeof textoFonte !== "string") {
      res.status(400).json({ error: "Texto de origem inválido." });
      return;
    }
    if (typeof textoFonte === "string" && textoFonte.length > 200000) {
      res.status(413).json({ error: "Texto de origem acima de 200.000 caracteres." });
      return;
    }

    const updated = await comFilaDeEscrita(() => prisma.process.update({
      where: { id: process.id },
      data: {
        resumoIa: resumo.trim(),
        buscaNormalizada: montarBuscaNormalizada({ ...process, resumoIa: resumo.trim() }),
        resumoGeradoEm: new Date(),
      },
    }));

    // Texto que originou o resumo (tabela própria, fora de qualquer busca):
    // string não vazia grava/atualiza; string vazia ou null remove; omitido mantém
    // (edição manual do resumo preserva a fonte da última geração).
    let detalheFonte = "";
    if (typeof textoFonte === "string" && textoFonte.trim()) {
      await prisma.processResumoFonte.upsert({
        where: { processId: process.id },
        update: { texto: textoFonte },
        create: { processId: process.id, texto: textoFonte },
      });
      detalheFonte = ` + fonte ${textoFonte.length} caractere(s)`;
    } else if (textoFonte !== undefined) {
      await prisma.processResumoFonte.deleteMany({ where: { processId: process.id } });
      detalheFonte = " + fonte removida";
    }

    await registrarAuditoria(req, "salvar resumo", process.numeroSei, `${resumo.trim().length} caractere(s)${detalheFonte}`);

    res.json({ process: updated });
  } catch (error: any) {
    console.error("[RESUMO] Save error:", error);
    res.status(500).json({ error: "Erro ao salvar resumo." });
  }
});

// Generate AI summary (preview only)
router.post("/:id/resumo", upload.array("files", 20), async (req: Request, res: Response) => {
  const files = (req.files as Express.Multer.File[]) || [];
  const tempPaths: string[] = [];

  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    // Normaliza \r\n/\r para \n: contador do diálogo, validação e fonte usam a mesma medida.
    const textoManual = (req.body.textoManual || "").replace(/\r\n?/g, "\n").trim();

    // Mesmo limite do diálogo no frontend (mostrado com contador no campo de texto).
    if (textoManual.length > 100000) {
      res.status(413).json({ error: "Texto manual acima de 100.000 caracteres. Reduza a entrada para gerar o resumo." });
      return;
    }

    if ((!files || files.length === 0) && !textoManual) {
      res.status(400).json({ error: "Envie arquivos ou digite o texto para gerar o resumo." });
      return;
    }

    const blocos: string[] = [];

    // Texto inserido manualmente
    if (textoManual) {
      blocos.push(`--- Texto inserido manualmente ---\n${textoManual}`);
    }

    // Texto extraído de arquivos
    for (const file of files) {
      tempPaths.push(file.path);
      try {
        const texto = await extrairTexto(file.path, file.originalname);
        blocos.push(`--- Arquivo: ${file.originalname} ---\n${texto}`);
      } catch (err: any) {
        console.warn(`[RESUMO] Falha ao extrair texto de ${file.originalname}: ${err.message}`);
        blocos.push(`--- Arquivo: ${file.originalname} ---\n[Falha na extração do texto]`);
      }
    }

    const textoCompleto = blocos.length > 0 ? blocos.join("\n\n") + "\n" : "";

    if (!textoCompleto.trim()) {
      res.status(422).json({ error: "Não foi possível extrair texto dos arquivos enviados." });
      return;
    }

    // Agregado (texto manual + textos extraídos dos arquivos): manual pode ir até
    // 100.000 e os arquivos entram por cima — teto total de 200.000.
    if (textoCompleto.length > 200000) {
      res.status(413).json({ error: "Texto excessivo (manual + arquivos acima de 200.000 caracteres). Envie menos arquivos ou reduza o texto." });
      return;
    }

    const resumo = await gerarResumo(textoCompleto);

    await registrarAuditoria(req, "gerar resumo", process.numeroSei, `${files?.length ?? 0} arquivo(s)${textoManual ? " + texto manual" : ""}`);

    // O texto que originou o resumo é devolvido ao cliente e só vai ao banco
    // quando o usuário salvar (POST /:id/resumo/save).
    res.json({ resumo, textoFonte: textoCompleto });
  } catch (error: any) {
    console.error("[RESUMO] Generation error:", error);
    res.status(500).json({ error: "Erro ao gerar resumo." });
  } finally {
    for (const p of tempPaths) {
      unlink(p, () => {});
    }
  }
});

// Get AI summary
router.get("/:id/resumo", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({
      where: { id: req.params.id },
      select: { resumoIa: true, resumoGeradoEm: true, nivelAcesso: true, unidades: true, unidadeAtual: true },
    });

    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    res.json({ resumoIa: process.resumoIa, resumoGeradoEm: process.resumoGeradoEm });
  } catch (error) {
    console.error("[RESUMO] Get error:", error);
    res.status(500).json({ error: "Erro ao buscar resumo." });
  }
});

// Texto que originou o resumo salvo (manual + arquivos). Fica em tabela própria:
// não é buscado pela listagem, pelo k-NN de encaminhamento nem por nenhum filtro.
router.get("/:id/resumo/fonte", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({
      where: { id: req.params.id },
      select: { id: true, nivelAcesso: true, unidades: true, unidadeAtual: true },
    });

    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const fonte = await prisma.processResumoFonte.findUnique({ where: { processId: process.id } });
    res.json({ textoFonte: fonte?.texto ?? null });
  } catch (error) {
    console.error("[RESUMO] Fonte error:", error);
    res.status(500).json({ error: "Erro ao buscar o texto de origem do resumo." });
  }
});

// Generate AI summary from SEI documents (first 3 oldest)
// Annotations
router.post("/:id/anotacoes", async (req: Request, res: Response) => {
  try {
    const { content } = req.body;

    if (!content || !content.trim()) {
      res.status(400).json({ error: "Conteúdo da anotação é obrigatório." });
      return;
    }

    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: req.user!.userId } });

    const annotation = await prisma.annotation.create({
      data: {
        processId: process.id,
        userId: req.user!.userId,
        userName: user?.name || req.user!.email,
        content: content.trim(),
      },
    });

    await registrarAuditoria(req, "criar anotação", process.numeroSei, content.trim().slice(0, 120));

    res.status(201).json(annotation);
  } catch (error) {
    console.error("[ANNOTATIONS] Create error:", error);
    res.status(500).json({ error: "Erro ao criar anotação." });
  }
});

router.get("/:id/anotacoes", async (req: Request, res: Response) => {
  try {
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }

    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const annotations = await prisma.annotation.findMany({
      where: { processId: req.params.id },
      orderBy: { createdAt: "desc" },
    });

    res.json(annotations);
  } catch (error) {
    console.error("[ANNOTATIONS] List error:", error);
    res.status(500).json({ error: "Erro ao listar anotações." });
  }
});

// Update annotation (only by author)
router.put("/:id/anotacoes/:anotacaoId", async (req: Request, res: Response) => {
  try {
    const { content } = req.body;

    if (!content || !content.trim()) {
      res.status(400).json({ error: "Conteúdo da anotação é obrigatório." });
      return;
    }

    // ACL do PROCESSO da rota: sem acesso ao processo, não se edita anotação
    // nele (antes o :id era ignorado e só a autoria era checada).
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }
    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const annotation = await prisma.annotation.findUnique({
      where: { id: req.params.anotacaoId },
    });

    if (!annotation || annotation.processId !== process.id) {
      res.status(404).json({ error: "Anotação não encontrada." });
      return;
    }

    if (annotation.userId !== req.user!.userId) {
      res.status(403).json({ error: "Você só pode editar suas próprias anotações." });
      return;
    }

    const updated = await prisma.annotation.update({
      where: { id: req.params.anotacaoId },
      data: { content: content.trim() },
    });

    const procEdicao = await prisma.process.findUnique({
      where: { id: annotation.processId },
      select: { numeroSei: true },
    });
    await registrarAuditoria(req, "editar anotação", procEdicao?.numeroSei || annotation.processId, content.trim().slice(0, 120));

    res.json(updated);
  } catch (error) {
    console.error("[ANNOTATIONS] Update error:", error);
    res.status(500).json({ error: "Erro ao atualizar anotação." });
  }
});

// Delete annotation (author or admin)
router.delete("/:id/anotacoes/:anotacaoId", async (req: Request, res: Response) => {
  try {
    // ACL do PROCESSO da rota (mesma regra do PUT): acesso ao processo antes
    // de qualquer operação na anotação.
    const process = await prisma.process.findUnique({ where: { id: req.params.id } });
    if (!process) {
      res.status(404).json({ error: "Processo não encontrado." });
      return;
    }
    const { acesso } = await permissaoDeAcesso(req.user!.userId, process);
    if (!acesso.permitido) {
      res.status(403).json({ error: acesso.motivo || "Acesso negado." });
      return;
    }

    const annotation = await prisma.annotation.findUnique({
      where: { id: req.params.anotacaoId },
    });

    if (!annotation || annotation.processId !== process.id) {
      res.status(404).json({ error: "Anotação não encontrada." });
      return;
    }

    if (annotation.userId !== req.user!.userId && req.user!.role !== "admin") {
      res.status(403).json({ error: "Você não tem permissão para excluir esta anotação." });
      return;
    }

    await prisma.annotation.delete({ where: { id: req.params.anotacaoId } });

    const procExclusao = await prisma.process.findUnique({
      where: { id: annotation.processId },
      select: { numeroSei: true },
    });
    await registrarAuditoria(req, "excluir anotação", procExclusao?.numeroSei || annotation.processId, `anotação ${req.params.anotacaoId}`);

    res.json({ message: "Anotação excluída com sucesso." });
  } catch (error) {
    console.error("[ANNOTATIONS] Delete error:", error);
    res.status(500).json({ error: "Erro ao excluir anotação." });
  }
});

export default router;
