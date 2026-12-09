# Cores do ClinFy: regra 60-30-10

Desde 0.48.6 (09/12/2026). Os tokens ficam em `packages/extension/styles.css`, para a extensão, e em `packages/connector/public/implantacao.css`, para a página de implantação. Os dois arquivos usam os mesmos nomes e valores. Os componentes usam só esses tokens.

## Papéis

| Papel | Tokens (claro) | Onde aparece |
|---|---|---|
| **60% neutro** | `--bg` #FBFCFB, `--surface` #F2F5F4, `--border` #DDE4E2 | Fundo, cartões, trilhos, divisórias |
| **30% apoio** | `--text` #1B2A30, `--muted` #5A6B70, `--support` #0A3D36, `--mark` #4A6670 (`--mark-soft`) | Texto e títulos; faixa do topo e lateral (`--support`); gráficos, avatares, contadores, marcadores e realces de hover (`--mark`) |
| **10% destaque** | `--accent` #0B6B5E, `--on-accent` #FFFFFF, `--accent-hover` #08574C, `--accent-soft` #E3F0EC | Só ação e decisão (lista abaixo) |

O destaque continua o verde pinho da marca. Um laranja foi descartado: ficaria quase igual ao vermelho de erro (1,1:1) e ao âmbar de aviso.

**Onde o destaque entra:**
- botão principal;
- item selecionado ou ativo: aba, chip, segmento, horário escolhido, opção da busca e etapa atual;
- contorno de foco;
- link de ação;
- pedido do Copilot: cartão, selo, chip e consulta marcada.

**Onde o destaque não entra:**
- avatar, contador, gráfico, legenda, KPI e marcador da linha do tempo;
- coluna de hoje da agenda;
- balão de prévia de mensagem;
- `code`;
- hover de botão secundário, chip ou cartão. Esses usam `--mark`.

**Cores de estado:** `--ok`, `--warn`, `--err`, `--remind` e as cores `--deep-*` do topo são exceções funcionais. Sempre vêm com texto ou ícone. A menta (`--deep-mint`, `--mint`) só aparece sobre o fundo escuro do topo e da lateral, no logo e no foco.

## Estados

| Estado | Regra |
|---|---|
| Hover do botão principal | `--accent-hover`, cerca de 8% mais escuro no claro e mais claro no escuro |
| Foco | Contorno de 2px em `--accent` com afastamento de 2px. Sobre o fundo escuro da lateral, em `--mint` |
| Desativado | Botão principal com opacidade de 40%; na implantação, também com `cursor: not-allowed` |

## Contraste (WCAG)

| Combinação | Claro | Escuro | Mínimo |
|---|---|---|---|
| `--text` sobre `--bg` | 14,37 | 14,69 | 4,5 |
| `--text` sobre `--surface` | 13,48 | — | 4,5 |
| `--muted` sobre `--bg` | 5,41 | 7,06 | 4,5 |
| `--muted` sobre `--surface` | 5,08 | — | 4,5 |
| `--accent` (texto e link) sobre `--bg` | 6,23 | 8,37 | 4,5 |
| `--accent` sobre `--surface` | 5,84 | — | 4,5 |
| `--on-accent` sobre `--accent` (botão) | 6,40 | 8,12 | 4,5 |
| `--on-accent` sobre `--accent-hover` | 8,47 | 9,68 | 4,5 |
| `--mark` sobre `--bg` (dados e UI) | 5,96 | 6,90 | 3,0 |
| `--mark` sobre `--surface` | 5,59 | 6,19 | 3,0 |
| `--support` sobre `--bg` | 11,78 | — | 7,0 (apoio sobre fundo) |
| `--line` (contorno de campo) sobre `--bg` | 3,27 | — | 3,0 |
| Menta sobre `--support` (topo e lateral) | 7,46 | 10,33 | 3,0 |

**Combinações proibidas** (abaixo de 3:1 ou sem distinção):
- `--accent` sobre `--support`, 1,89:1: o botão de destaque nunca fica sobre o topo ou a lateral escuros. Ali vale a menta.
- `--mark` ao lado de `--accent` como par de cores num gráfico: têm quase a mesma luminosidade (1,04:1). Gráfico usa só `--mark`.
- Texto branco sobre `--mark-soft` ou `--accent-soft`: esses fundos claros pedem `--text`.

## Teste do olho semicerrado

Desfocando a tela, o ponto que salta deve ser o botão principal, por exemplo "Confirmar agendamento", ou o pedido do Copilot quando há um. Os gráficos do Painel, os avatares e os contadores ficam em ardósia, no nível do texto.
