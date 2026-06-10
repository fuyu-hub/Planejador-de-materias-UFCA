# Planejador Acadêmico UFCA · Engenharia Civil

Aplicação web estática para planejamento de horários e semestres.

## Instalação e execução

Este é um projeto **100% Client-Side**, o que significa que todos os dados e processamentos ocorrem diretamente no seu navegador. 

Para utilizar:
1. Abra o arquivo `index.html` em qualquer navegador.
2. Registre suas aprovações em "Disciplinas Pagas".
3. Planeje seu semestre em "Horário".

Os dados de infraestrutura e turmas são carregados automaticamente da pasta `/data` do repositório.

## Funcionalidades

- **Privacidade Total** — Seus dados (disciplinas pagas e turmas) são salvos apenas no seu navegador (`localStorage`).
- **Disciplinas Pagas** — Registre aprovações; alimenta verificação de pré-requisitos.
- **Horário 2026.2** — Grade com dropdown por célula, filtrado automaticamente por:
  - Disciplinas disponíveis *naquele* dia/horário.
  - Somente disciplinas com pré-requisitos atendidos.
  - Disciplinas já aprovadas não aparecem.
- **Exportação** — Gere um arquivo `.ics` para importar sua grade no Google Calendar / Apple Calendar.



## Estrutura de arquivos

```
planejador_ufca/
├── index.html                 # Aplicação principal (SPA)
├── README.md                  # Documentação
└── data/
    ├── estrutura_curricular.csv   # Currículo (não alterar)
    └── turmas_2026_2.csv          # Turmas do semestre atual
```
