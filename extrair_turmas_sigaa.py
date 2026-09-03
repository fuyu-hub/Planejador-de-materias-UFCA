#!/usr/bin/env python3
"""Extrai a tabela de turmas de uma página HTML salva do SIGAA para CSV.

Uso:
    python extrair_turmas_sigaa.py pagina_sigaa.html turmas.csv

O CSV gerado usa UTF-8 com BOM e mantém as mesmas 11 colunas do arquivo
turmas_2026_2.csv fornecido como referência.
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


def extrair_turmas(caminho_html: Path) -> list[dict[str, str | int]]:
    if caminho_html.suffix.lower() not in {".html", ".htm"}:
        raise ValueError(
            "Este extrator espera a página HTML salva do SIGAA. "
            "O arquivo fornecido nesta análise também era HTML, não PDF."
        )

    leitor = LeitorTabelaSIGAA()
    leitor.feed(decodificar_html(caminho_html.read_bytes()))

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
