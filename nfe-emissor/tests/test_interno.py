"""Endpoints internos do app TurboNotas (Nuvemshop): só o Turbo Prospect chama, sempre assinado."""
import time
import unittest
from unittest import mock

import test_nfe  # define DATA_DIR/NFE_INTERNAL_SECRET antes de importar o app  # noqa: F401


class TestInterno(unittest.TestCase):
    CONTA = "conta-nuvem-0001"

    @classmethod
    def setUpClass(cls):
        from app import create_app
        cls.app = create_app()
        cls.app.config["TESTING"] = True

    def cli(self, papel="owner", leitura="0"):
        from app import tenant
        ts = str(int(time.time()))
        sig = tenant.assinatura(self.CONTA, "dono@exemplo.com", papel, "", leitura, ts, "")
        c = self.app.test_client()
        c.environ_base.update({"HTTP_X_TURBO_ACCOUNT": self.CONTA, "HTTP_X_TURBO_USER": "dono@exemplo.com",
                               "HTTP_X_TURBO_ROLE": papel, "HTTP_X_TURBO_LIMIT": "", "HTTP_X_TURBO_READONLY": leitura,
                               "HTTP_X_TURBO_TS": ts, "HTTP_X_TURBO_SIG": sig, "HTTP_X_TURBO_STORAGE_MB": ""})
        return c

    def test_sem_assinatura_recusa(self):
        self.assertEqual(self.app.test_client().post("/interno/nuvemshop", json={"store_id": "1", "access_token": "x"}).status_code, 403)

    def test_membro_comum_recusado(self):
        self.assertEqual(self.cli("member").post("/interno/nuvemshop", json={"store_id": "1", "access_token": "x"}).status_code, 403)

    def test_salvar_sem_csrf_e_validar(self):
        c = self.cli()
        self.assertEqual(c.post("/interno/nuvemshop", json={"store_id": "abc", "access_token": "x"}).status_code, 400)
        r = c.post("/interno/nuvemshop", json={"store_id": "123456", "access_token": "tok-secreto"})
        self.assertEqual(r.status_code, 200)
        from app import tenant
        from app.db import get_db
        from app.integracoes import importador
        with self.app.test_request_context("/", environ_overrides={}):
            from flask import g
            g.conta = self.CONTA
            cfg = importador.carregar_config(get_db(), "nuvemshop")
        self.assertEqual(cfg, {"store_id": "123456", "access_token": "tok-secreto"})

    def test_remover(self):
        c = self.cli()
        c.post("/interno/nuvemshop", json={"store_id": "9", "access_token": "t"})
        self.assertEqual(c.delete("/interno/nuvemshop").status_code, 200)
        from flask import g
        from app.db import get_db
        from app.integracoes import importador
        with self.app.test_request_context("/"):
            g.conta = self.CONTA
            self.assertEqual(importador.carregar_config(get_db(), "nuvemshop"), {})

    def test_importar_chama_importador(self):
        c = self.cli()
        resp = {"novos": 2, "duplicados": 1, "ignorados": ["a"], "avisos": []}
        with mock.patch("app.interno.importador.importar", return_value=resp) as m, \
             mock.patch("app.interno.servico.carregar_empresa", return_value={}):
            r = c.post("/interno/nuvemshop/importar", json={"dias": 2})
        self.assertEqual(r.json, {"novos": 2, "duplicados": 1, "ignorados": 1})
        self.assertEqual(m.call_args[0][1], "nuvemshop")
        self.assertEqual(m.call_args[0][4], 2)

    def test_somente_leitura_bloqueia(self):
        self.assertEqual(self.cli(leitura="1").post("/interno/nuvemshop", json={"store_id": "1", "access_token": "x"}).status_code, 403)

    def test_marca_turbonotas(self):
        html = self.cli().get("/").get_data(as_text=True)
        self.assertIn("TurboNotas", html)
        self.assertIn("brand-symbol.png", html)


if __name__ == "__main__":
    unittest.main()
