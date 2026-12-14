#!/usr/bin/env python3
"""Máscara de CPF nas duas saídas públicas, sem modificar o CSV de origem."""
import argparse
import json
import re
from pathlib import Path

CPF = re.compile(r"(?P<head>[0-9]{3})(?:[0-9]{6}|\.[0-9]{3}\.[0-9]{3}-)(?P<tail>[0-9]{2})")
INLINE = re.compile(r'(<script id="dataset" type="application/json">)(.*?)(</script>)', re.S)


def encode(obj):
    # Mesmo JSON em ambas as saídas; impede encerrar o script HTML com dados.
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def public_projection(dataset):
    if set(dataset) != {"months", "rows"} or not isinstance(dataset["rows"], list):
        raise ValueError("Estrutura do painel de Pagamentos inesperada.")
    rows = []
    for row in dataset["rows"]:
        if not isinstance(row, list) or len(row) != 14:
            raise ValueError("Estrutura de linha de Pagamentos inesperada.")
        value = row[2]
        m = CPF.fullmatch(str(value).strip())
        # Não dependa do dígito verificador: um CPF com erro não deve passar inteiro.
        rows.append([*row[:2], f"{m['head']}.***.***-{m['tail']}", *row[3:]] if m else row)
    return {"months": dataset["months"], "rows": rows}


def read_current(folder):
    html = folder / "index.html"
    external = folder / "pagamentos-dados.json"
    contents = html.read_bytes().decode("utf-8")
    matches = list(INLINE.finditer(contents))
    if len(matches) != 1:
        raise ValueError("Dataset único do painel não encontrado no HTML.")
    inline = json.loads(matches[0][2])
    data = json.loads(external.read_text(encoding="utf-8"))
    if inline != data:
        raise ValueError("HTML e JSON de Pagamentos estão divergentes.")
    return html, external, contents, matches[0], data


def verify_public(folder):
    _, _, _, _, data = read_current(folder)
    if public_projection(data) != data:
        raise ValueError("Publicação bloqueada: identificador completo no painel de Pagamentos.")


def migrate_current(folder):
    html, external, contents, match, data = read_current(folder)
    projected = public_projection(data)
    if projected != data:
        serialized = encode(projected)
        html.write_bytes((contents[:match.start(2)] + serialized + contents[match.end(2):]).encode("utf-8"))
        external.write_text(serialized, encoding="utf-8")
    verify_public(folder)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("operation", choices=("verificar", "mascarar-base-atual"))
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    try:
        (verify_public if args.operation == "verificar" else migrate_current)(args.directory)
    except (OSError, ValueError, TypeError) as exc:
        # Evita ecoar valores ou conteúdo de arquivo em logs públicos.
        raise SystemExit(f"Verificação de privacidade do painel falhou ({type(exc).__name__}).")
