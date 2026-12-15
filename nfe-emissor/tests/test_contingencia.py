"""Contingência (SVC-AN / SVC-RS). A SEFAZ é simulada: provam a lógica, não a aceitação real da SEFAZ."""
import io
import re
import unittest
import uuid
from unittest import mock

import test_nfe  # define DATA_DIR/NFE_INTERNAL_SECRET antes de importar o app
from test_nfe import CNPJ_EMPRESA, NS, SENHA_PFX, _ret_autorizacao, gerar_pfx
from lxml import etree

from app.nfe import sefaz
from app.nfe.sefaz_urls import contingencia_da_uf, listar_urls
from app.nfe.xml_builder import construir_nfe


def autorizado(nfe_el, chave, svc=None):
    return {"status": "autorizada", "cstat": "100", "xmotivo": "Autorizado o uso da NF-e",
            "protocolo": "135260000000099", "dh_autorizacao": "2026-11-22T12:00:05-03:00",
            "recibo": None, "resposta": "<ok/>",
            "xml_proc": sefaz.montar_nfe_proc(nfe_el, _ret_autorizacao(chave).find(f"{{{NS}}}protNFe"))}


ONLINE = {"cstat": "107", "xmotivo": "Servico em Operacao", "tempo_medio": None, "resposta": "<x/>"}


class TestUrlsContingencia(unittest.TestCase):
    def test_ufs_e_urls(self):
        self.assertEqual(contingencia_da_uf("SP"), "SVC-AN")
        self.assertEqual(contingencia_da_uf("MG"), "SVC-AN")
        for uf in ("PR", "PE", "BA", "GO", "AM", "CE", "MA", "MS", "MT"):
            self.assertEqual(contingencia_da_uf(uf), "SVC-RS")
        u = listar_urls("SVC-AN", "1")
        self.assertEqual(u["NFeAutorizacao4"], "https://www.svc.fazenda.gov.br/NFeAutorizacao4/NFeAutorizacao4.asmx")
        self.assertTrue(listar_urls("SVC-AN", "2")["NFeStatusServico4"].startswith("https://hom.svc.fazenda.gov.br/"))
        self.assertTrue(all(listar_urls("SVC-RS", "1").values()))


class TestXmlContingencia(unittest.TestCase):
    def _montar(self, tp_emis):
        return construir_nfe(test_nfe.EMPRESA, test_nfe.CLIENTE, [test_nfe.item("A")], test_nfe.NOTA, numero=9,
                             dh_emissao=test_nfe.DH, cnf="48271905", tp_amb="2", tp_emis=tp_emis,
                             dh_cont=test_nfe.DH, x_just="Indisponibilidade do ambiente de autorizacao")

    def test_tpemis_chave_e_justificativa(self):
        for tp in (6, 7):
            nfe, chave, _ = self._montar(tp)
            self.assertEqual(chave[34], str(tp))          # tpEmis é a posição 35 da chave
            ide = nfe.find(f"{{{NS}}}infNFe/{{{NS}}}ide")
            filhos = [etree.QName(c).localname for c in ide]
            self.assertEqual(ide.find(f"{{{NS}}}tpEmis").text, str(tp))
            self.assertEqual(filhos[-3:], ["verProc", "dhCont", "xJust"])
            self.assertGreaterEqual(len(ide.find(f"{{{NS}}}xJust").text), 15)

    def test_normal_nao_tem_dhcont(self):
        nfe, chave, _ = test_nfe.montar()
        ide = nfe.find(f"{{{NS}}}infNFe/{{{NS}}}ide")
        self.assertEqual(chave[34], "1")
        self.assertIsNone(ide.find(f"{{{NS}}}dhCont"))
        self.assertIsNone(ide.find(f"{{{NS}}}xJust"))


class TestTransporte(unittest.TestCase):
    def test_conexao_recusada_e_indisponivel_e_nunca_enviou(self):
        import requests
        from urllib3.exceptions import NewConnectionError
        ctx = sefaz.Contexto(autorizador="SP", ambiente="2", pem="/dev/null")
        erro = requests.exceptions.ConnectionError(NewConnectionError(None, "recusada"))
        with mock.patch("app.nfe.sefaz.requests.post", side_effect=erro):
            with self.assertRaises(sefaz.SefazIndisponivel) as c:
                sefaz.chamar("NFeStatusServico4", "<x/>", ctx)
        self.assertTrue(c.exception.nunca_enviou)

    def test_conexao_abortada_no_meio_nao_e_nunca_enviou(self):
        import requests
        ctx = sefaz.Contexto(autorizador="SP", ambiente="2", pem="/dev/null")
        with mock.patch("app.nfe.sefaz.requests.post",
                        side_effect=requests.exceptions.ConnectionError("Connection aborted.")):
            with self.assertRaises(sefaz.SefazIndisponivel) as c:
                sefaz.chamar("NFeAutorizacao4", "<x/>", ctx)
        self.assertFalse(c.exception.nunca_enviou)

    def test_http_503_e_indisponivel(self):
        ctx = sefaz.Contexto(autorizador="SP", ambiente="2", pem="/dev/null")
        resp = mock.Mock(status_code=503, content=b"<html>Service Unavailable")
        with mock.patch("app.nfe.sefaz.requests.post", return_value=resp):
            with self.assertRaises(sefaz.SefazIndisponivel):
                sefaz.chamar("NFeStatusServico4", "<x/>", ctx)

    def test_timeout_de_leitura_continua_sendo_timeout(self):
        import requests
        ctx = sefaz.Contexto(autorizador="SP", ambiente="2", pem="/dev/null")
        with mock.patch("app.nfe.sefaz.requests.post", side_effect=requests.exceptions.ReadTimeout()):
            with self.assertRaises(sefaz.SefazTimeout):
                sefaz.chamar("NFeAutorizacao4", "<x/>", ctx)


class TestEmissaoEmContingencia(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from app import create_app
        cls.app = create_app()
        cls.app.config["TESTING"] = True

    def setUp(self):
        from app import tenant
        import time
        self.conta = "conta-svc-" + uuid.uuid4().hex[:10]
        ts = str(int(time.time()))
        sig = tenant.assinatura(self.conta, "dono@exemplo.com", "owner", "", "0", ts, "")
        self.c = self.app.test_client()
        self.c.environ_base.update({
            "HTTP_X_TURBO_ACCOUNT": self.conta, "HTTP_X_TURBO_USER": "dono@exemplo.com",
            "HTTP_X_TURBO_ROLE": "owner", "HTTP_X_TURBO_LIMIT": "", "HTTP_X_TURBO_READONLY": "0",
            "HTTP_X_TURBO_TS": ts, "HTTP_X_TURBO_SIG": sig, "HTTP_X_TURBO_STORAGE_MB": ""})
        self.preparar()

    def token(self, caminho):
        m = re.search(r'name="csrf_token" value="([^"]+)"', self.c.get(caminho).get_data(as_text=True))
        self.assertIsNotNone(m, caminho)
        return m.group(1)

    def post(self, caminho, dados, token_de=None, **kw):
        return self.c.post(caminho, data={**dados, "csrf_token": self.token(token_de or caminho)},
                           follow_redirects=True, **kw)

    def preparar(self, uf="SP", cod_mun="3525904"):
        self.post("/configuracoes", {
            "cnpj": CNPJ_EMPRESA, "razao_social": "EMPRESA TESTE LTDA", "ie": "111222333444", "crt": "1",
            "cep": "13201000", "logradouro": "Rua das Flores", "numero": "100", "bairro": "Centro",
            "municipio": "Jundiai", "cod_municipio": cod_mun, "uf": uf, "ambiente": "2",
            "serie": "1", "ultimo_numero": "0"}, token_de="/configuracoes")
        self.post("/configuracoes/certificado", {"senha_certificado": SENHA_PFX, "certificado": (
            io.BytesIO(gerar_pfx()), "cert.pfx")}, token_de="/configuracoes",
            content_type="multipart/form-data")
        self.post("/produtos/novo", {
            "codigo": "CAM-001", "descricao": "Camiseta Algodao", "preco": "49,90", "ncm": "61091000",
            "unidade": "UN", "origem": "0", "cfop": "5102", "cst_icms": "102", "aliq_icms": "0",
            "cst_pis": "49", "cst_cofins": "49", "aliq_pis": "0", "aliq_cofins": "0"})
        self.post("/clientes/novo", {
            "documento": "529.982.247-25", "nome": "Maria da Silva", "ind_ie_dest": "9",
            "cep": "01310100", "logradouro": "Av. Brasil", "numero": "500", "bairro": "Jardim",
            "municipio": "Sao Paulo", "cod_municipio": "3550308", "uf": "SP"})

    def nova_nota(self) -> int:
        self.post("/notas/nova", {"cliente_id": "1", "produto_id": ["1"], "quantidade": ["1"],
                                  "valor_unitario": ["49,90"], "forma_pagto": "17", "mod_frete": "9",
                                  "valor_frete": "0", "valor_desconto": "0", "valor_outras": "0"})
        return self.linha("SELECT MAX(id) i FROM notas")["i"]

    def linha(self, sql, *args):
        from flask import g
        from app.db import get_db
        with self.app.test_request_context("/"):
            g.conta = self.conta
            r = get_db().execute(sql, args).fetchone()
            return dict(r) if r else None

    def emitir(self, nid):
        return self.post(f"/notas/{nid}/emitir", {}, token_de=f"/notas/{nid}").get_data(as_text=True)

    def modo(self, modo, svc=""):
        self.post("/contingencia", {"modo": modo, "svc": svc}, token_de="/configuracoes")

    # --- cenários -------------------------------------------------------------------
    def test_sefaz_fora_no_teste_de_status_emite_pela_svc(self):
        nid = self.nova_nota()
        visto = {}

        def autorizar(nfe_el, chave, lote, ctx):
            visto.update(aut=ctx.autorizador, xml=etree.tostring(nfe_el).decode(), chave=chave)
            return autorizado(nfe_el, chave)
        with mock.patch("app.servico.sefaz.status_servico", side_effect=sefaz.SefazIndisponivel("fora", True)), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=autorizar):
            html = self.emitir(nid)
        self.assertIn("CONTINGÊNCIA (SVC-AN)", html)
        self.assertEqual(visto["aut"], "SVC-AN")
        self.assertIn("<tpEmis>6</tpEmis>", visto["xml"])
        self.assertIn("<dhCont>", visto["xml"])
        self.assertIn("<xJust>", visto["xml"])
        n = self.linha("SELECT * FROM notas WHERE id = ?", nid)
        self.assertEqual((n["status"], n["contingencia"], n["chave"][34]), ("autorizada", "SVC-AN", "6"))
        # banner aparece e o DANFE sai com o aviso
        self.assertIn("SEFAZ INDISPONÍVEL", self.c.get("/").get_data(as_text=True))
        d = self.c.get(f"/notas/{nid}/danfe.pdf")
        self.assertTrue(d.data.startswith(b"%PDF"))
        self.assertIn("contingência (SVC-AN)", self.c.get(f"/notas/{nid}").get_data(as_text=True))

    def test_uf_do_parana_usa_svc_rs(self):
        self.post("/configuracoes", {
            "cnpj": CNPJ_EMPRESA, "razao_social": "EMPRESA TESTE LTDA", "ie": "111222333444", "crt": "1",
            "cep": "80010000", "logradouro": "Rua A", "numero": "1", "bairro": "Centro",
            "municipio": "Curitiba", "cod_municipio": "4106902", "uf": "PR", "ambiente": "2",
            "serie": "1", "ultimo_numero": "0"}, token_de="/configuracoes")
        nid = self.nova_nota()
        visto = {}
        # destinatário em SP e emitente em PR: operação interestadual (CFOP é ajustado pelo emissor)
        with mock.patch("app.servico.sefaz.status_servico", side_effect=sefaz.SefazIndisponivel("fora", True)), \
                mock.patch("app.servico.sefaz.autorizar",
                           side_effect=lambda n, c, l, ctx: (visto.update(a=ctx.autorizador, c=c), autorizado(n, c))[1]):
            self.emitir(nid)
        self.assertEqual(visto.get("a"), "SVC-RS")
        self.assertEqual(visto["c"][34], "7")

    def test_cai_na_hora_do_envio_sem_conectar_troca_para_svc(self):
        nid = self.nova_nota()
        chamadas = []

        def autorizar(nfe_el, chave, lote, ctx):
            chamadas.append(ctx.autorizador)
            if ctx.autorizador == "SP":
                raise sefaz.SefazIndisponivel("Não foi possível conectar", nunca_enviou=True)
            return autorizado(nfe_el, chave)
        with mock.patch("app.servico.sefaz.status_servico", return_value=ONLINE), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=autorizar):
            html = self.emitir(nid)
        self.assertEqual(chamadas, ["SP", "SVC-AN"])
        self.assertIn("CONTINGÊNCIA", html)
        n = self.linha("SELECT * FROM notas WHERE id = ?", nid)
        self.assertEqual(n["numero"], 1)                  # o mesmo número é reaproveitado
        self.assertEqual(n["contingencia"], "SVC-AN")

    def test_sefaz_responde_108_paralisada_troca_para_svc(self):
        nid = self.nova_nota()
        chamadas = []

        def autorizar(nfe_el, chave, lote, ctx):
            chamadas.append(ctx.autorizador)
            if ctx.autorizador == "SP":
                return {"status": "rejeitada", "cstat": "108", "xmotivo": "Servico Paralisado Momentaneamente",
                        "protocolo": None, "dh_autorizacao": None, "recibo": None, "resposta": "<x/>"}
            return autorizado(nfe_el, chave)
        with mock.patch("app.servico.sefaz.status_servico", return_value=ONLINE), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=autorizar):
            self.emitir(nid)
        self.assertEqual(chamadas, ["SP", "SVC-AN"])
        self.assertEqual(self.linha("SELECT status FROM notas WHERE id = ?", nid)["status"], "autorizada")

    def test_timeout_depois_do_envio_NAO_vai_para_svc(self):
        nid = self.nova_nota()
        chamadas = []

        def autorizar(nfe_el, chave, lote, ctx):
            chamadas.append(ctx.autorizador)
            raise sefaz.SefazTimeout("A SEFAZ não respondeu a tempo.")
        with mock.patch("app.servico.sefaz.status_servico", return_value=ONLINE), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=autorizar):
            html = self.emitir(nid)
        self.assertEqual(chamadas, ["SP"])                # nada de SVC: poderia duplicar a nota
        self.assertIn("PENDENTE", html)
        self.assertEqual(self.linha("SELECT status FROM notas WHERE id = ?", nid)["status"], "pendente")

    def test_conexao_abortada_no_meio_fica_pendente(self):
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.status_servico", return_value=ONLINE), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=sefaz.SefazIndisponivel("abortada", False)):
            self.emitir(nid)
        self.assertEqual(self.linha("SELECT status FROM notas WHERE id = ?", nid)["status"], "pendente")

    def test_modo_manual_vai_direto_para_svc_sem_testar(self):
        self.modo("manual")
        self.assertIn("CONTINGÊNCIA FORÇADA", self.c.get("/").get_data(as_text=True))
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.status_servico", side_effect=AssertionError("não deveria testar")), \
                mock.patch("app.servico.sefaz.autorizar",
                           side_effect=lambda n, c, l, ctx: autorizado(n, c)) as m:
            self.emitir(nid)
        self.assertEqual(m.call_args[0][3].autorizador, "SVC-AN")
        self.assertEqual(self.linha("SELECT contingencia FROM notas WHERE id = ?", nid)["contingencia"], "SVC-AN")
        self.modo("auto")
        self.assertNotIn("CONTINGÊNCIA FORÇADA", self.c.get("/").get_data(as_text=True))

    def test_modo_desligado_nao_usa_svc(self):
        self.modo("desligada")
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.status_servico", side_effect=AssertionError("não deveria testar")), \
                mock.patch("app.servico.sefaz.autorizar",
                           side_effect=sefaz.SefazIndisponivel("fora do ar", True)) as m:
            html = self.emitir(nid)
        self.assertEqual(m.call_count, 1)
        self.assertEqual(self.linha("SELECT status FROM notas WHERE id = ?", nid)["status"], "rascunho")
        self.assertIn("fora do ar", html)

    def test_sefaz_e_svc_fora_deixa_rascunho_com_mensagem(self):
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.status_servico", side_effect=sefaz.SefazIndisponivel("fora", True)), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=sefaz.SefazIndisponivel("fora", True)):
            html = self.emitir(nid)
        self.assertIn("estão indisponíveis", html)
        n = self.linha("SELECT status, numero FROM notas WHERE id = ?", nid)
        self.assertEqual(n["status"], "rascunho")
        # depois que a SEFAZ volta, a mesma nota sai pelo caminho normal, sem pular número
        with mock.patch("app.servico.sefaz.status_servico", return_value=ONLINE), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=lambda n_, c, l, ctx: autorizado(n_, c)) as m:
            self.post("/contingencia/verificar", {}, token_de="/configuracoes")   # força novo teste
            self.emitir(nid)
        self.assertEqual(m.call_args[0][3].autorizador, "SP")
        n2 = self.linha("SELECT * FROM notas WHERE id = ?", nid)
        self.assertEqual((n2["status"], n2["numero"], n2["contingencia"]), ("autorizada", n["numero"], None))

    def test_erro_de_tls_ou_endereco_nao_vira_contingencia(self):
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.status_servico", side_effect=sefaz.SefazErro("Falha TLS")), \
                mock.patch("app.servico.sefaz.autorizar", side_effect=sefaz.SefazErro("Falha TLS")) as m:
            html = self.emitir(nid)
        self.assertEqual(m.call_args[0][3].autorizador, "SP")
        self.assertIn("Falha TLS", html)
        self.assertNotIn("SEFAZ INDISPONÍVEL", self.c.get("/").get_data(as_text=True))

    def test_consulta_e_cancelamento_de_nota_em_contingencia_vao_para_a_svc(self):
        self.modo("manual")
        nid = self.nova_nota()
        with mock.patch("app.servico.sefaz.autorizar", side_effect=lambda n, c, l, ctx: autorizado(n, c)):
            self.emitir(nid)
        visto = {}
        with mock.patch("app.servico.sefaz.consultar_chave",
                        side_effect=lambda ch, nfe, ctx: (visto.update(c=ctx.autorizador),
                                                          {"cstat": "100", "xmotivo": "ok", "resposta": "<x/>",
                                                           "status": "autorizada", "protocolo": "1",
                                                           "dh_autorizacao": "2026-11-22T12:00:05-03:00",
                                                           "xml_proc": None})[1]):
            self.post(f"/notas/{nid}/consultar", {}, token_de=f"/notas/{nid}")
        self.assertEqual(visto["c"], "SVC-AN")
        with mock.patch("app.servico.sefaz.cancelar",
                        side_effect=lambda **kw: (visto.update(x=kw["ctx"].autorizador),
                                                  {"cstat": "135", "xmotivo": "ok", "protocolo": "2",
                                                   "cancelada": True, "xml_evento": "<p/>", "resposta": "<x/>"})[1]):
            self.post(f"/notas/{nid}/cancelar", {"justificativa": "Pedido cancelado pelo cliente"},
                      token_de=f"/notas/{nid}")
        self.assertEqual(visto["x"], "SVC-AN")

    def test_tela_de_configuracao_e_verificar(self):
        html = self.c.get("/configuracoes").get_data(as_text=True)
        self.assertIn("Contingência (SEFAZ fora do ar)", html)
        self.assertIn("SVC-AN", html)
        with mock.patch("app.servico.sefaz.status_servico",
                        side_effect=lambda cuf, ctx: ONLINE if ctx.autorizador == "SVC-AN" else (_ for _ in ()).throw(sefaz.SefazIndisponivel("sem rede", True))):
            html = self.post("/contingencia/verificar", {}, token_de="/configuracoes").get_data(as_text=True)
        self.assertIn("FORA DO AR", html)
        self.assertIn("no ar", html)
        self.assertIn("SEFAZ INDISPONÍVEL", self.c.get("/").get_data(as_text=True))
        self.post("/contingencia", {"modo": "xpto"}, token_de="/configuracoes")   # inválido é ignorado
        self.assertEqual(self.linha("SELECT valor FROM ajustes WHERE chave='contingencia_modo'"), None)

    def test_banco_antigo_ganha_coluna(self):
        import sqlite3
        from app.db import SCHEMA, migrar
        con = sqlite3.connect(":memory:")
        con.executescript(SCHEMA.replace("    contingencia TEXT,                              -- SVC-AN / SVC-RS (vazio = emissão normal)\n", ""))
        self.assertNotIn("contingencia", {r[1] for r in con.execute("PRAGMA table_info(notas)")})
        migrar(con)
        self.assertIn("contingencia", {r[1] for r in con.execute("PRAGMA table_info(notas)")})


if __name__ == "__main__":
    unittest.main()
