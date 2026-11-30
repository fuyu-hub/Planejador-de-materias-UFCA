#!/usr/bin/env python3
"""Extrai as turmas de uma página HTML salva do SIGAA para CSV.

Uso:
    python extrair_turmas_sigaa.py pagina_sigaa.html data/turmas_AAAA_P.csv

Páginas suportadas (o tipo é detectado automaticamente):

* "Turmas abertas" (tabela #lista-turmas): traz docentes, local e horários
  por extenso ("SEG 08:00-10:00").
* "Solicitação de Abertura de Turma" (menu Ensino > Consultar Turmas do
  Próx. Semestre): traz só componente, horário no código SIGAA ("246M24") e
  vagas. CH e tipo vêm de data/estrutura_curricular.csv; docente e local
  ficam "A DEFINIR".

O CSV gerado usa UTF-8 com BOM e sempre as mesmas 11 colunas.
"""

from __future__ import annotations

import argparse
import csv
import re
import sys
from html.parser import HTMLParser
from pathlib import Path


COLUNAS = [
    "Codigo",
    "Disciplina",
    "Turma",
    "Docente(s)",
    "CH (h)",
    "Tipo",
    "Modalidade",
    "Situacao",
    "Dias/Horarios",
    "Local",
    "Matriculas/Cap",
]


def compactar(texto: str) -> str:
    return " ".join(texto.split())


def decodificar_html(conteudo: bytes) -> str:
    cabecalho = conteudo[:4096].decode("ascii", errors="ignore")
    encontrado = re.search(r"charset\s*=\s*['\"]?([\w.-]+)", cabecalho, re.I)
    candidatos = []
    if encontrado:
        candidatos.append(encontrado.group(1))
    candidatos.extend(["utf-8", "cp1252", "latin-1"])

    for codificacao in candidatos:
        try:
            return conteudo.decode(codificacao)
        except (LookupError, UnicodeDecodeError):
            continue
    raise ValueError("Não foi possível identificar a codificação do HTML.")


class LeitorTabelaSIGAA(HTMLParser):
    """Lê somente as linhas diretas da tabela #lista-turmas."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.na_tabela = False
        self.profundidade_tabela = 0
        self.classe_linha: set[str] | None = None
        self.celulas_linha: list[str] = []
        self.buffer_celula: list[str] | None = None
        self.linhas: list[tuple[set[str], list[str]]] = []
        self.buffer_legenda: list[str] | None = None
        self.legenda = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        atributos = dict(attrs)
        if tag == "table":
            if self.na_tabela:
                self.profundidade_tabela += 1
            elif atributos.get("id") == "lista-turmas":
                self.na_tabela = True
                self.profundidade_tabela = 1
            return

        if not self.na_tabela or self.profundidade_tabela != 1:
            return

        if tag == "caption":
            self.buffer_legenda = []
        elif tag == "tr":
            self.classe_linha = set((atributos.get("class") or "").split())
            self.celulas_linha = []
        elif tag in {"td", "th"} and self.classe_linha is not None:
            self.buffer_celula = []
        elif tag == "br" and self.buffer_celula is not None:
            self.buffer_celula.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if not self.na_tabela:
            return

        if tag == "table":
            self.profundidade_tabela -= 1
            if self.profundidade_tabela == 0:
                self.na_tabela = False
            return

        if self.profundidade_tabela != 1:
            return

        if tag == "caption" and self.buffer_legenda is not None:
            self.legenda = compactar("".join(self.buffer_legenda))
            self.buffer_legenda = None
        elif tag in {"td", "th"} and self.buffer_celula is not None:
            self.celulas_linha.append("".join(self.buffer_celula).strip())
            self.buffer_celula = None
        elif tag == "tr" and self.classe_linha is not None:
            self.linhas.append((self.classe_linha, self.celulas_linha))
            self.classe_linha = None
            self.celulas_linha = []

    def handle_data(self, data: str) -> None:
        if not self.na_tabela or self.profundidade_tabela != 1:
            return
        if self.buffer_celula is not None:
            self.buffer_celula.append(data)
        if self.buffer_legenda is not None:
            self.buffer_legenda.append(data)


def normalizar_docentes(texto: str) -> tuple[str, int | str]:
    horas = [int(valor) for valor in re.findall(r"\((\d+)h\)", texto, re.I)]
    sem_horas = compactar(re.sub(r"\s*\(\d+h\)", "", texto, flags=re.I))
    docentes = " | ".join(compactar(nome) for nome in sem_horas.split(" e "))
    return docentes, sum(horas) if horas else ""


def normalizar_horarios(texto: str) -> str:
    partes = [compactar(parte) for parte in texto.splitlines()]
    partes = [
        parte
        for parte in partes
        if parte and not re.fullmatch(r"\(\d{2}/\d{2}/\d{4}\s*-\s*\d{2}/\d{2}/\d{4}\)", parte)
    ]
    return " | ".join(partes)


def extrair_turmas(caminho_html: Path, caminho_curriculo: Path | None = None) -> list[dict[str, str | int]]:
    if caminho_html.suffix.lower() not in {".html", ".htm"}:
        raise ValueError("Este extrator espera a página HTML salva do SIGAA (.html).")

    conteudo = decodificar_html(caminho_html.read_bytes())
    if 'id="lista-turmas"' not in conteudo and "Lista de Solicita" in conteudo:
        curriculo = carregar_curriculo(
            caminho_curriculo or Path(__file__).parent / "data" / "estrutura_curricular.csv"
        )
        return extrair_solicitacoes(conteudo, curriculo)

    leitor = LeitorTabelaSIGAA()
    leitor.feed(conteudo)

    codigo = ""
    disciplina = ""
    turmas: list[dict[str, str | int]] = []

    for classes, celulas in leitor.linhas:
        if "destaque" in classes and celulas:
            titulo = compactar(celulas[0])
            encontrado = re.match(
                r"(\S+)\s*-\s*(.*?)\s*\(GRADUAÇÃO\)\s*$", titulo, re.I
            )
            if not encontrado:
                raise ValueError(f"Cabeçalho de disciplina não reconhecido: {titulo!r}")
            codigo, disciplina = encontrado.groups()
            continue

        eh_turma = bool({"linhaPar", "linhaImpar"} & classes) and "no-hover" not in classes
        if not eh_turma:
            continue
        if not codigo or not disciplina or len(celulas) < 9:
            raise ValueError(f"Linha de turma incompleta: {celulas!r}")

        valores = [compactar(valor) for valor in celulas]
        turma = re.sub(r"^Turma\s+", "", valores[1], flags=re.I)
        docentes, carga_horaria = normalizar_docentes(celulas[2])
        matriculas = re.sub(r"\s*alunos?\s*$", "", valores[8], flags=re.I).strip()

        turmas.append(
            {
                "Codigo": codigo,
                "Disciplina": disciplina,
                "Turma": turma,
                "Docente(s)": docentes,
                "CH (h)": carga_horaria,
                "Tipo": valores[3],
                "Modalidade": valores[4],
                "Situacao": valores[5],
                "Dias/Horarios": normalizar_horarios(celulas[6]),
                "Local": valores[7],
                "Matriculas/Cap": matriculas,
            }
        )

    esperado = re.search(r"\((\d+)\)", leitor.legenda)
    if esperado and len(turmas) != int(esperado.group(1)):
        raise ValueError(
            f"A página informa {esperado.group(1)} turmas, mas {len(turmas)} foram extraídas."
        )
    if not turmas:
        raise ValueError("Nenhuma turma foi encontrada na tabela #lista-turmas.")

    chaves = [(str(t["Codigo"]), str(t["Turma"])) for t in turmas]
    if len(chaves) != len(set(chaves)):
        raise ValueError("Foram encontradas turmas duplicadas por código e número da turma.")
    turmas.sort(key=lambda turma: (str(turma["Codigo"]), str(turma["Turma"])))
    return turmas


# ── Página "Solicitação de Abertura de Turma" ─────────────────────────────────
# Código de horário SIGAA/UFCA: <dias><turno><horários>, ex.: "246M24".
#   dias: 2=SEG 3=TER 4=QUA 5=QUI 6=SEX 7=SAB
#   turno: M (base 07h), T (base 12h), N (base 17h)
#   horário: cada dígito par d é a aula de 1h que começa em base + d/2
#     M2=08h M4=09h M6=10h M8=11h · T2=13h T4=14h T6=15h T8=16h · N0=17h N2=18h
# Conferido com as turmas de 2026.1 (ex.: "35T8 35N0" = TER/QUI 16:00-18:00).
DIAS_SIGAA = {"2": "SEG", "3": "TER", "4": "QUA", "5": "QUI", "6": "SEX", "7": "SAB"}
BASE_TURNO = {"M": 7, "T": 12, "N": 17}
ORDEM_DIAS = list(DIAS_SIGAA.values())


def decodificar_horario_sigaa(codigo: str) -> str:
    """Converte "2M68 4T8 4N0" em "SEG 10:00-12:00 | QUA 16:00-18:00"."""
    horas: dict[str, set[int]] = {}
    for token in codigo.split():
        encontrado = re.fullmatch(r"([2-7]+)([MTN])(\d+)", token)
        if not encontrado:
            raise ValueError(f"Código de horário não reconhecido: {token!r}")
        dias, turno, slots = encontrado.groups()
        for slot in slots:
            if int(slot) % 2:
                raise ValueError(f"Horário ímpar não suportado em {token!r}")
            inicio = BASE_TURNO[turno] + int(slot) // 2
            for dia in dias:
                horas.setdefault(DIAS_SIGAA[dia], set()).add(inicio)

    partes = []
    for dia in sorted(horas, key=ORDEM_DIAS.index):
        lista = sorted(horas[dia])
        # agrupa horas consecutivas em blocos
        inicio = fim = lista[0]
        for h in lista[1:]:
            if h == fim + 1:
                fim = h
                continue
            partes.append(f"{dia} {inicio:02d}:00-{fim + 1:02d}:00")
            inicio = fim = h
        partes.append(f"{dia} {inicio:02d}:00-{fim + 1:02d}:00")
    return " | ".join(partes)


class LeitorSolicitacoes(HTMLParser):
    """Lê as linhas da tabela "Lista de Solicitações"."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.na_tabela = False
        self.na_legenda = False
        self.legenda: list[str] = []
        self.linha: list[str] | None = None
        self.celula: list[str] | None = None
        self.profundidade = 0
        self.linhas: list[list[str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        atributos = dict(attrs)
        if tag == "table":
            if self.na_tabela:
                self.profundidade += 1
            elif "listagem" in (atributos.get("class") or ""):
                self.na_tabela, self.profundidade, self.legenda = True, 1, []
            return
        if not self.na_tabela or self.profundidade != 1:
            return
        if tag == "caption":
            self.na_legenda = True
        elif tag == "tr":
            classes = set((atributos.get("class") or "").split())
            self.linha = [] if {"linhaPar", "linhaImpar"} & classes else None
        elif tag == "td" and self.linha is not None:
            self.celula = []

    def handle_endtag(self, tag: str) -> None:
        if not self.na_tabela:
            return
        if tag == "table":
            self.profundidade -= 1
            if self.profundidade == 0:
                self.na_tabela = False
            return
        if self.profundidade != 1:
            return
        if tag == "caption":
            self.na_legenda = False
        elif tag == "td" and self.celula is not None and self.linha is not None:
            self.linha.append(compactar("".join(self.celula)))
            self.celula = None
        elif tag == "tr" and self.linha is not None:
            if "Solicita" in "".join(self.legenda):
                self.linhas.append(self.linha)
            self.linha = None

    def handle_data(self, data: str) -> None:
        if self.na_tabela and self.profundidade == 1:
            if self.na_legenda:
                self.legenda.append(data)
            if self.celula is not None:
                self.celula.append(data)


def carregar_curriculo(caminho: Path) -> dict[str, dict[str, str]]:
    if not caminho.exists():
        return {}
    with caminho.open(encoding="utf-8-sig", newline="") as arquivo:
        return {linha["Codigo"]: linha for linha in csv.DictReader(arquivo)}


def extrair_solicitacoes(
    conteudo: str, curriculo: dict[str, dict[str, str]]
) -> list[dict[str, str | int]]:
    leitor = LeitorSolicitacoes()
    leitor.feed(conteudo)
    turmas: list[dict[str, str | int]] = []
    contagem: dict[str, int] = {}
    for celulas in leitor.linhas:
        if len(celulas) < 6:
            raise ValueError(f"Linha de solicitação incompleta: {celulas!r}")
        _periodo, componente, _tipo, situacao, horario, vagas = celulas[:6]
        encontrado = re.match(r"(\S+)\s*-\s*(.+)$", componente)
        if not encontrado:
            raise ValueError(f"Componente não reconhecido: {componente!r}")
        codigo, disciplina = encontrado.groups()
        contagem[codigo] = contagem.get(codigo, 0) + 1
        info = curriculo.get(codigo, {})
        if not info:
            # código antigo: procura a disciplina do currículo que o lista como equivalente
            equivalente = next(
                (c for c in curriculo.values()
                 if re.search(rf"\b{re.escape(codigo)}\b", c.get("Equivalencias") or "")),
                None,
            )
            if equivalente:
                info = {"CH_Total": equivalente["CH_Total"], "Natureza": equivalente["Natureza"]}
                print(f"Aviso: {codigo} é equivalente a {equivalente['Codigo']}.", file=sys.stderr)
            else:
                print(f"Aviso: {codigo} não está na estrutura curricular.", file=sys.stderr)
        turmas.append(
            {
                "Codigo": codigo,
                "Disciplina": info.get("Disciplina") or disciplina,
                "Turma": f"{contagem[codigo]:02d}",
                "Docente(s)": "A DEFINIR",
                "CH (h)": info.get("CH_Total", ""),
                "Tipo": "OPTATIVO" if info.get("Natureza") == "OPTATIVO" else "REGULAR",
                "Modalidade": "Presencial",
                "Situacao": situacao.upper(),
                "Dias/Horarios": decodificar_horario_sigaa(horario),
                "Local": "A DEFINIR",
                "Matriculas/Cap": f"0/{vagas}",
            }
        )
    if not turmas:
        raise ValueError("Nenhuma solicitação de turma foi encontrada.")
    turmas.sort(key=lambda t: (str(t["Disciplina"]), str(t["Turma"])))
    return turmas


def salvar_csv(turmas: list[dict[str, str | int]], destino: Path) -> None:
    destino.parent.mkdir(parents=True, exist_ok=True)
    with destino.open("w", encoding="utf-8-sig", newline="") as arquivo:
        escritor = csv.DictWriter(arquivo, fieldnames=COLUNAS, lineterminator="\r\n")
        escritor.writeheader()
        escritor.writerows(turmas)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Extrai a tabela de turmas de um HTML salvo do SIGAA para CSV."
    )
    parser.add_argument("entrada", type=Path, help="arquivo .html salvo do SIGAA")
    parser.add_argument(
        "saida",
        nargs="?",
        type=Path,
        help="CSV de destino (padrão: mesmo nome da entrada, com extensão .csv)",
    )
    args = parser.parse_args()
    saida = args.saida or args.entrada.with_suffix(".csv")

    try:
        turmas = extrair_turmas(args.entrada)
        salvar_csv(turmas, saida)
    except (OSError, ValueError) as erro:
        print(f"Erro: {erro}", file=sys.stderr)
        return 1

    print(f"{len(turmas)} turmas salvas em {saida}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
