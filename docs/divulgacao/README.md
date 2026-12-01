# ClinFy: o atendimento da clínica, sem sair da conversa

Registro de 01/12/2026, na versão 0.47.0, com o ClinFy já em uso nas primeiras clínicas.

## O que é

O **ClinFy** é uma extensão para **plataformas omnichannel**. Hoje ele roda dentro da **Kentro**, a plataforma onde a recepção da clínica conversa com os pacientes pelo WhatsApp. O ClinFy fica ao lado de cada conversa e se conecta ao sistema de gestão (ERP) da clínica.

## O problema

O paciente chama no WhatsApp, e o atendente precisa sair da conversa, abrir o sistema da clínica, procurar a agenda, voltar e copiar o horário. Cada troca de tela é um paciente esperando e uma chance de errar.

## O que o atendente faz sem sair do atendimento

- 🔎 Acha o paciente na hora, por telefone, CPF ou nome (a busca por nome depende do ERP).
- 📅 Vê a agenda dos profissionais e os horários livres.
- ✅ Marca, remarca e cancela consultas, gravando no sistema da clínica.
- 🔔 Envia a confirmação de véspera pelo WhatsApp.
- ⏱️ Acompanha o tempo de espera: chegada, chamada e fim da consulta.
- 💳 Lança a cobrança do paciente, nos ERPs que permitem.

A gestão da clínica ganha um **painel** com confirmações, atividade da equipe, cobranças e tempo de espera.

## Como foi construído

- **Um conector por sistema.** O ClinFy conversa com ERPs diferentes (Asa, Luna/Avelar, Enlace, Clinicorp, Feegow). Um sistema novo entra por configuração, sem reescrever o produto.
- **Segurança primeiro.** Nenhum dado de paciente vai para métricas ou registros, e cada gravação no ERP é conferida antes, para não marcar o mesmo horário duas vezes.
- **Implantação guiada.** Uma página própria cadastra a clínica, testa a conexão com o ERP e acompanha o uso.

O foco é o omnichannel, porque é onde o atendimento acontece. A ideia é crescer: mais plataformas, mais clínicas e outras empresas com o mesmo desafio.

## Telas

As imagens usam as telas reais do ClinFy com **dados fictícios** (pacientes, profissionais e números de exemplo).

| | |
|---|---|
| ![Conversa com o ClinFy ao lado](clinfy-post-1.png) | ![Agenda do dia](clinfy-post-2.png) |
| **Conversa:** o ClinFy ao lado do WhatsApp, com as consultas da paciente. | **Agenda:** ocupação, horários livres e sala de espera. |
| ![Painel da clínica](clinfy-post-3.png) | |
| **Painel:** confirmações, atividade da equipe e tempo de espera. | |
