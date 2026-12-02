"""Reconhecimento de produtos repetidos, NCM padrão, lote e correção na nota."""
import sqlite3
import unittest

# Os módulos do app são importados só dentro dos testes: o test_nfe define as variáveis de ambiente (DATA_DIR...)
# ao ser carregado, e importar `app` antes disso fixaria a configuração errada para os demais testes.
catalogo = dbmod = importacao = importador = None


def _carregar():
    global catalogo, dbmod, importacao, importador
    from app import catalogo as c, db as d, importacao as i
    from app.integracoes import importador as im
    catalogo, dbmod, importacao, importador = c, d, i, im


def novo_db():
    con = sqlite3.connect(":memory:")
    con.row_factory = sqlite3.Row
    con.executescript(dbmod.SCHEMA)
    try:
        dbmod.migrar(con)
    except Exception:
        pass
    return con


def pedido_item(sku, desc, ean=""):
    return {"sku": sku, "descricao": desc, "preco": "10.00", "quantidade": "1", "ean": ean}


class TestCatalogo(unittest.TestCase):
    def setUp(self):
        _carregar()
        self.db = novo_db()

    def test_importador_nao_duplica_com_codigo_novo(self):
        a = importador._produto(self.db, pedido_item("LINHA-1", "Camiseta Azul M"), [], ncm_padrao="61091000")
        b = importador._produto(self.db, pedido_item("LINHA-999", "camiseta  azul (M)"), [], ncm_padrao="61091000")
        self.assertEqual(a["id"], b["id"])
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM produtos").fetchone()[0], 1)
        self.assertEqual(b["codigo"], "LINHA-1")
        self.assertEqual(b["ncm"], "61091000")
        # o código novo virou apelido e é reconhecido sem depender da descrição
        c = importador._produto(self.db, pedido_item("LINHA-999", "Outro nome qualquer"), [])
        self.assertEqual(c["id"], a["id"])

    def test_ncm_padrao_completa_existente_sem_ncm(self):
        a = importador._produto(self.db, pedido_item("X1", "Meia"), [])
        self.assertEqual(a["ncm"], "")
        b = importador._produto(self.db, pedido_item("X1", "Meia"), [], ncm_padrao="61159500")
        self.assertEqual(b["ncm"], "61159500")
        self.assertEqual(b["pendente"], 0)

    def test_planilha_mantem_codigo_existente(self):
        importacao.aplicar(self.db, "produto", [(2, {"codigo": "A1", "descricao": "Boné Preto", "ean": "7891234567895"})],
                           ncm_padrao="65050090")
        r = importacao.aplicar(self.db, "produto", [(2, {"codigo": "ZZ-77", "descricao": "Boné preto"}),
                                                    (3, {"codigo": "QQ", "descricao": "Outra coisa", "ean": "7891234567895"})])
        self.assertEqual(r.criados, 0)
        self.assertEqual(r.reconhecidos, 2)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM produtos").fetchone()[0], 1)
        self.assertEqual(self.db.execute("SELECT ncm FROM produtos").fetchone()[0], "65050090")

    def test_lote_e_validacao(self):
        for i in range(3):
            importador._produto(self.db, pedido_item(f"S{i}", f"Item {i}"), [])
        ids = [r["id"] for r in self.db.execute("SELECT id FROM produtos")]
        campos, erros = catalogo.validar_lote({"ncm": "1234", "cfop": ""}, "1")
        self.assertTrue(erros)
        campos, erros = catalogo.validar_lote({"ncm": "6109.10.00"}, "1")
        self.assertEqual((campos, erros), ({"ncm": "61091000"}, []))
        self.assertEqual(catalogo.aplicar_lote(self.db, ids, campos, "1"), 3)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM produtos WHERE pendente = 1").fetchone()[0], 0)
        campos2, _ = catalogo.validar_lote({"ncm": "99999999"}, "1")
        self.assertEqual(catalogo.aplicar_lote(self.db, ids, campos2, "1", so_vazios=True), 0)

    def test_unificar(self):
        self.db.execute("INSERT INTO produtos (codigo, descricao, ncm, preco, pendente) VALUES ('A','Copo',  '',1,1)")
        self.db.execute("INSERT INTO produtos (codigo, descricao, ncm, preco, pendente) VALUES ('B','copo','39241000',1,0)")
        g = catalogo.grupos_duplicados(self.db)
        self.assertEqual(len(g), 1)
        self.assertEqual(g[0][0]["codigo"], "B")
        self.assertEqual(catalogo.unificar(self.db, [r["id"] for r in g[0]], "1"), 1)
        self.assertEqual(self.db.execute("SELECT COUNT(*) FROM produtos").fetchone()[0], 1)
        self.assertIsNotNone(self.db.execute("SELECT 1 FROM produto_aliases WHERE codigo_externo = 'A'").fetchone())


if __name__ == "__main__":
    unittest.main()
