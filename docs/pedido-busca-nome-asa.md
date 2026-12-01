# Busca de paciente por nome — pedido à Asa

Situação em **01/12/2026** (ClinFy 0.47.0). Este é o rascunho do pedido à Asa para a pendência **P9** (`pendencias.md`). As rotas seguem as convenções da Asa: `POST`, parâmetros na query string, prefixo `api-` e o mesmo `Authorization` (ver `superpowers/asa-api.md`).

## Por que pedimos

Hoje a API da Asa só acha o paciente por **CPF ou telefone** (`api-agendamento-paciente-instituicao` e `api-agendamentos-futuros`). Na recepção, o paciente muitas vezes liga ou chega sem o CPF em mãos, ou fala de outro número de telefone. O atendente precisa então sair da Kentro e procurar o nome dentro da Asa.

O ClinFy **já está pronto** para buscar por nome desde a 0.47.0: o campo de busca aceita nome, CPF ou telefone, mostra a lista de pacientes achados e abre a ficha do escolhido. Nas clínicas Asa, o campo avisa que a busca por nome não está disponível. Quando a Asa entregar a rota, a ligação do nosso lado é pequena e não exige versão nova da extensão.

## Rota pedida

| # | Rota sugerida | Tipo | Parâmetros | Retorno |
|---|---|---|---|---|
| N1 | `api-agendamento-pacientes-busca` (ou `nome` aceito em `api-agendamento-paciente-instituicao`) | L | `nome` (mínimo 3 letras); opcionais `nascimento` (`YYYY-MM-DD`) para desempatar e `limite` (padrão 20) | `pacientes[]` com os campos abaixo |

**Comportamento esperado:**

- **Vários resultados.** Nomes se repetem: a rota devolve uma **lista**, não o primeiro paciente.
- **Busca por parte do nome**, sem diferenciar maiúsculas e minúsculas nem acentos ("jose silva" acha "José da Silva").
- **Ordem:** os nomes mais parecidos primeiro e, entre iguais, os mais recentes.
- **Limite** de 20 resultados, para a resposta ser rápida. Se houver mais, um campo `mais: true` basta: o atendente refina a busca.
- **Só pacientes da instituição** do token, como nas outras rotas.
- **Sem resultado:** lista vazia com HTTP 200, e não um erro.

**Campos de cada paciente:**

| Campo | Exemplo | Por que |
|---|---|---|
| `paciente_id` | `"128734"` | Abrir a ficha e marcar sem nova busca |
| `nome` | `"Maria da Silva"` | Mostrar na lista |
| `nascimento` | `"1990-05-02"` | Diferenciar homônimos |
| `cpf` | `"12345678909"` | Abrir a ficha pela busca de CPF; a tela mostra só mascarado |
| `telefone` | `"11987654321"` | Quando não houver CPF |

## Aproveitar o mesmo contato

Pedidos da área de paciente que já estão nas pendências e combinam com este:

| Pendência | Pedido |
|---|---|
| **P10** | Devolver o `cpf` em `api-agendamento-paciente-instituicao` (hoje só vem em `agendamentos-futuros`). |
| **P8** | Devolver o `paciente.id` em `horarios-agendados` (hoje vem nulo). |
| **P12** | Edição parcial do cadastro, sem sobrescrever a ficha quando o CPF já existe. |

## Do nosso lado, quando a Asa entregar

1. Implementar `buscarPorNome` no adaptador da Asa (`packages/connector/src/erp/asa/adaptador.ts`), chamando a rota nova.
2. Fazer a Asa responder `busca_nome: true` em `/v1/capacidades` (`buscaPorNomeDe`, em `src/erp/catalogo.ts`).
3. Testar com dados reais numa clínica Asa e riscar a P9 em `pendencias.md`.
