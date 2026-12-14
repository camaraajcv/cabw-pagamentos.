"""Verificações locais com dados totalmente fictícios; sem GitHub ou Drive."""
import csv
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from mascarar_cpf_pagamentos import public_projection, read_current, verify_public


def pago(month, ne, code, amount, kind):
    return [month, ne, code, "FAVORECIDO FICTÍCIO", "000A", "", "000001", "",
            "339039", "", "PI-TESTE", "", amount, kind]


class Mascara(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.p = Path(self.temp.name)
        shutil.copy(ROOT / "painel-template.html", self.p)
        self.old = {
            "months": ["NOV/2026", "DEZ/2026"],
            "rows": [
                pago("NOV/2026", "2026NE000001", "123.456.789-45", 40.25, "exercicio"),
                pago("NOV/2026", "2025NE000002", "12345678000199", 16.75, "rap"),
                pago("DEZ/2026", "2026NE000003", "00044444401", 19, "exercicio"),
                pago("DEZ/2026", "2025NE000004", "COMP1", 21.50, "rap"),
            ],
        }
        payload = json.dumps(self.old)
        tpl = (self.p / "painel-template.html").read_text(encoding="utf-8")
        (self.p / "index.html").write_text(tpl.replace("__DATASET__", payload).replace("__UPDATED_AT__", "Atualizada em 12/12/2026 09:34"), encoding="utf-8")
        (self.p / "pagamentos-dados.json").write_text(payload, encoding="utf-8")
        with (self.p / "pagamentos-fonte.csv").open("w", encoding="utf-8", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["DEZ/2026"])
            writer.writerow([""] * 16 + ["DESPESAS PAGAS", "RESTOS A PAGAR PAGOS"])
            writer.writerow([""])
            for row in self.old["rows"][2:]:
                line = [""] * 18
                for pos, value in zip((0,2,3,4,5,6,7,10,11,14,15),row[1:12]):
                    line[pos] = value
                line[16 if row[13] == "exercicio" else 17] = row[12]
                writer.writerow(line)

    def run_script(self, name, *args, ok=True):
        r = subprocess.run([sys.executable, str(ROOT / "scripts" / name), *args],
                           cwd=self.p, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.assertEqual(r.returncode == 0, ok, (r.returncode, r.stderr.decode()))
        return r

    def test_converter_publicacao_e_carimbo(self):
        self.run_script("converter_pagamentos.py")
        self.run_script("publicar_pagamentos.py", "--somente-conferencia", ok=False)
        self.run_script("publicar_pagamentos.py")
        _, _, _, _, data = read_current(self.p)
        self.assertEqual(data, public_projection(self.old))
        self.assertEqual([r[2] for r in data["rows"]],
            ["123.***.***-45", "12345678000199", "000.***.***-01", "COMP1"])
        self.run_script("converter_pagamentos.py")
        self.run_script("publicar_pagamentos.py", "--somente-conferencia")
        verify_public(self.p)
        self.assertIn("Conferida em", (self.p / "index.html").read_text(encoding="utf-8"))

    def test_migracao_e_bloqueio(self):
        self.run_script("mascarar_cpf_pagamentos.py", "verificar", ".", ok=False)
        self.run_script("mascarar_cpf_pagamentos.py", "mascarar-base-atual", ".")
        self.run_script("mascarar_cpf_pagamentos.py", "verificar", ".")
        _, _, _, _, data = read_current(self.p)
        self.assertEqual(data, public_projection(self.old))
        self.assertIn("Atualizada em 12/12/2026 09:34", (self.p / "index.html").read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
