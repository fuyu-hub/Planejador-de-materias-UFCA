# Planejador Acadêmico UFCA · Engenharia Civil

Aplicação web estática para planejamento de horários e semestres.

## Instalação e execução

Como este projeto é 100% Client-Side, basta abrir o ficheiro `index.html` usando um servidor local (ex: extensão **Live Server** do VS Code) ou hospedar diretamente no **GitHub Pages** / **Cloudflare Pages**.

Não é necessário instalar Python ou dependências de backend.

## Funcionalidades

- **Privacidade Total** — Seus dados (disciplinas pagas e turmas) são salvos apenas no seu navegador (`localStorage`).
- **Disciplinas Pagas** — Registre aprovações; alimenta verificação de pré-requisitos.
- **Horário 2026.1** — Grade com dropdown por célula, filtrado automaticamente por:
  - Disciplinas disponíveis *naquele* dia/horário.
  - Somente disciplinas com pré-requisitos atendidos.
  - Disciplinas já aprovadas não aparecem.
- **Exportação** — Gere um arquivo `.ics` para importar sua grade no Google Calendar / Apple Calendar.
- **Atualizar Turmas** — Upload de novo CSV ao iniciar cada semestre.

## Atualizar turmas por semestre

Acesse **📤 Atualizar Turmas** e faça upload do CSV com o seguinte formato:

| Coluna | Exemplo |
|--------|---------|
| Codigo | ECI0002 |
| Disciplina | ALGEBRA LINEAR |
| Turma | 01 |
| Docente(s) | Prof. Nome |
| CH (h) | 64 |
| Dias/Horarios | QUA 14:00-16:00 \| SEX 14:00-16:00 |
| Local | SALA A23 |
| Matriculas/Cap | 0/50 |

## Estrutura de arquivos

```
planejador_ufca/
├── index.html                 # Aplicação principal (SPA)
├── README.md                  # Documentação
└── data/
    ├── estrutura_curricular.csv   # Currículo (não alterar)
    └── turmas_2026_1.csv          # Turmas do semestre atual
```
