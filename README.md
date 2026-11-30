# Planejador Acadêmico UFCA · Engenharia Civil

Aplicação web estática para acompanhar o currículo e montar a grade de horários.

## Como usar

O site é **100% client-side**: seus dados ficam só no seu navegador (`localStorage`) e são salvos automaticamente.

1. **Disciplinas Pagas** — marque o que você já concluiu. Isso libera os pré-requisitos.
2. **Turmas Ofertadas** — veja todas as turmas do semestre com a sua situação em cada uma
   (disponível, falta pré-requisito, conflito, já aprovada) e adicione com um clique.
3. **Minha Grade** — clique em qualquer horário para ver as turmas que cabem ali.
   Conflitos ficam em vermelho; escolher outra turma da mesma disciplina troca a anterior.
4. Exporte a grade como **imagem** ou **.ics** (Google Agenda, Outlook, Apple Calendar).
5. Em **Início**, use *Exportar/Importar backup* para levar seus dados para outro dispositivo.

Use o seletor **Semestre** no topo para alternar entre os semestres disponíveis. Cada semestre tem sua própria grade.

### Rodando localmente

Os navegadores bloqueiam a leitura dos CSVs quando o `index.html` é aberto direto do disco, então sirva a pasta:

```powershell
python -m http.server 8000
```

e abra http://localhost:8000.

## Atualizando as turmas de um semestre

1. No SIGAA, salve a página (Ctrl+S, "Página completa") de uma destas telas:
   - **Ensino › Consultar Turmas do Próx. Semestre** (solicitações da coordenação — horários no código SIGAA, sem docente/sala), ou
   - a listagem de **turmas abertas** (com docentes, salas e horários por extenso).
2. Converta para CSV — o tipo de página é detectado automaticamente:

   ```powershell
   python extrair_turmas_sigaa.py "pagina_salva.html" data/turmas_2027_1.csv
   ```

3. Registre o semestre em `data/semestres.json` (o primeiro da lista é o padrão):

   ```json
   { "id": "2027.1", "arquivo": "turmas_2027_1.csv", "inicio": "2027-03-01", "fim": "2027-07-10" }
   ```

   - `inicio`/`fim` habilitam a exportação `.ics` (sem eles o botão fica desativado).
   - `previa: true` + `aviso` exibem um aviso no topo (útil enquanto as turmas são só solicitações).

### Código de horário do SIGAA

`246M24` = dias **2**(SEG) **4**(QUA) **6**(SEX), turno **M**, aulas **2** e **4**.
Cada dígito par `d` é a aula de 1h que começa em *base + d/2*, com base M=07h, T=12h, N=17h:
`M2`=08h, `M4`=09h, `M6`=10h, `M8`=11h, `T4`=14h, `T6`=15h, `T8`=16h, `N0`=17h.
Ex.: `35T8 35N0` = TER e QUI, 16:00–18:00.

## Estrutura de arquivos

```
planejador_ufca/
├── index.html                    # página (carrega React + Babel via CDN)
├── app.js                        # aplicação (JSX)
├── style.css
├── extrair_turmas_sigaa.py       # HTML do SIGAA → CSV de turmas
└── data/
    ├── semestres.json            # semestres disponíveis no seletor
    ├── estrutura_curricular.csv  # currículo, pré/co-requisitos e equivalências
    ├── turmas_2027_1.csv
    ├── turmas_2026_2.csv
    └── turmas_2026_1.csv
```
