import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { config } from "../config.js";

const TIPOS: Record<string, string> = {
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
};

// Mídia é servida por stream (nunca lida inteira na memória nem comprimida), com suporte a Range.
const MIDIA = new Set([TIPOS[".mp4"], TIPOS[".jpg"]]);

// Interpreta um único intervalo `bytes=a-b`, `a-` ou `-n`. null = inválido ou fora do tamanho (416).
function intervalo(h: string, tam: number): { ini: number; fim: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === "" && m[2] === "") || tam === 0) return null;
  if (m[1] === "") {
    const n = Number(m[2]);
    return n === 0 ? null : { ini: Math.max(tam - n, 0), fim: tam - 1 };
  }
  const ini = Number(m[1]);
  const fim = m[2] === "" ? tam - 1 : Math.min(Number(m[2]), tam - 1);
  return ini >= tam || fim < ini ? null : { ini, fim };
}

// Arquivo lido uma vez por processo (os estáticos só mudam num deploy, que reinicia o Conector), já
// comprimido em brotli e gzip, com uma ETag do conteúdo.
interface Arquivo { tipo: string; puro: Buffer; br: Buffer; gz: Buffer; etag: string }
const arquivos = new Map<string, Promise<Arquivo | null>>();

function carregar(caminho: string, tipo: string): Promise<Arquivo | null> {
  let p = arquivos.get(caminho);
  if (!p) {
    p = readFile(caminho).then(
      (puro) => ({
        tipo,
        puro,
        br: brotliCompressSync(puro, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
        gz: gzipSync(puro, { level: 9 }),
        etag: '"' + createHash("sha256").update(puro).digest("base64url").slice(0, 27) + '"',
      }),
      () => null,
    );
    arquivos.set(caminho, p);
    // Arquivo que não existe não fica guardado: pode aparecer depois.
    p.then((a) => { if (!a) arquivos.delete(caminho); });
  }
  return p;
}

function aceita(req: FastifyRequest, cod: string) {
  const v = req.headers["accept-encoding"];
  return typeof v === "string" && v.split(",").some((x) => x.trim().split(";")[0] === cod);
}

// Serve os estáticos da extensão. O host da Kentro exige CORS e carrega as telas num iframe,
// então aqui não pode haver X-Frame-Options (o tipo "Extensão" do Doca manda DENY).
// `dir` troca a pasta (testes).
export async function extensaoRoutes(app: FastifyInstance, opts: { dir?: string } = {}) {
  const raiz = resolve(opts.dir ?? config.extensionDir);

  app.get<{ Params: { "*": string }; Querystring: { v?: string } }>("/extensao/*", async (req, reply) => {
    const caminho = resolve(raiz, req.params["*"] || "manifest.json");
    const tipo = TIPOS[extname(caminho)];
    if (!caminho.startsWith(raiz + sep) || !tipo) return reply.code(404).send({ erro: "NAO_ENCONTRADO" });
    if (MIDIA.has(tipo)) {
      const st = await stat(caminho).catch(() => null);
      if (!st?.isFile()) return reply.code(404).send({ erro: "NAO_ENCONTRADO" });
      const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
      reply
        .header("Access-Control-Allow-Origin", "*")
        .header("X-Content-Type-Options", "nosniff")
        .header("Accept-Ranges", "bytes")
        .header("ETag", etag)
        .header("Cache-Control", req.query.v ? "public, max-age=31536000, immutable" : "no-cache")
        .type(tipo);
      const range = req.headers.range;
      if (typeof range !== "string") {
        if (req.headers["if-none-match"] === etag) return reply.code(304).send();
        return reply.header("Content-Length", st.size).send(createReadStream(caminho));
      }
      const r = intervalo(range, st.size);
      if (!r) return reply.code(416).header("Content-Range", `bytes */${st.size}`).send();
      return reply
        .code(206)
        .header("Content-Range", `bytes ${r.ini}-${r.fim}/${st.size}`)
        .header("Content-Length", r.fim - r.ini + 1)
        .send(createReadStream(caminho, { start: r.ini, end: r.fim }));
    }

    const a = await carregar(caminho, tipo);
    if (!a) return reply.code(404).send({ erro: "NAO_ENCONTRADO" });

    reply
      .header("Access-Control-Allow-Origin", "*")
      .header("X-Content-Type-Options", "nosniff")
      .header("Vary", "Accept-Encoding")
      .header("ETag", a.etag)
      // Telas e manifesto: o host busca sem versão na URL, então revalida sempre (com a ETag, a resposta
      // é um 304 vazio quando nada mudou). Scripts e estilo vêm com ?v=<versão>: a URL muda a cada versão,
      // então podem ficar guardados no navegador.
      .header("Cache-Control", req.query.v && tipo !== TIPOS[".html"] && tipo !== TIPOS[".json"] ? "public, max-age=31536000, immutable" : "no-cache");

    // CSP das telas: só o que não depende do host. script-src/connect-src/frame-ancestors ficam de fora:
    // o SDK (omni) é posto na página pelo host da Kentro, o endereço da API pode ser trocado por clínica e o
    // host abre as telas em domínios de cada cliente. Uma regra errada ali deixaria a extensão em branco.
    if (tipo === TIPOS[".html"]) reply.header("Content-Security-Policy", "object-src 'none'; base-uri 'none'; form-action 'none'");

    if (req.headers["if-none-match"] === a.etag) return reply.code(304).send();

    reply.type(a.tipo);
    if (aceita(req, "br")) return reply.header("Content-Encoding", "br").send(a.br);
    if (aceita(req, "gzip")) return reply.header("Content-Encoding", "gzip").send(a.gz);
    return reply.send(a.puro);
  });
}
