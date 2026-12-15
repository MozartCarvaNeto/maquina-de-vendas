"""Rotas da aplicação web."""
import io
import re
import zipfile
from pathlib import Path
from urllib.parse import urlparse
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation

import requests
from flask import (Blueprint, Response, abort, current_app, flash, g, jsonify, redirect,
                   render_template, request, send_file, session, url_for)

from . import security, servico, tenant
from .integracoes import PLATAFORMAS, ErroIntegracao, importador
from .integracoes import mercadolivre as ml
from . import backup as backup_notas, catalogo, importacao, logo
from .db import get_db
from .nfe import tabelas as T
from .nfe import tls
from .nfe.danfe import gerar_danfe
from .nfe.sefaz_urls import CONTINGENCIAS, SERVICOS, VERIFICADOS, autorizador_da_uf, listar_urls
from .nfe.sefaz_urls import padrao as sefaz_padrao
from .nfe.util import (limpar_texto, normalizar_cnpj, parse_decimal, sem_acento, so_digitos, validar_cnpj,
                       validar_documento)
from .nfe.xml_builder import DadosInvalidos
from .security import login_required

bp = Blueprint("main", __name__)

AUTORIZADORES_OPCOES = ["", "SP", "MG", "PR", "RS", "BA", "GO", "PE", "AM", "CE", "MS", "MT",
                        "SVRS", "SVAN"]


# ----------------------------------------------------------------------------------------
# Utilidades
# ----------------------------------------------------------------------------------------
def _f(nome: str) -> str:
    return request.form.get(nome, "").strip()


def _dec(nome: str, rotulo: str, erros: list, padrao: str = "0", minimo=0) -> str:
    try:
        v = parse_decimal(_f(nome) or padrao)
        if v < minimo:
            erros.append(f"{rotulo}: valor não pode ser negativo.")
        return format(v, "f")
    except ValueError:
        erros.append(f"{rotulo}: número inválido.")
        return padrao


def _flash_erros(erros):
    for e in erros:
        flash(e, "erro")


def _versao_estaticos() -> str:
    """Muda sozinha quando app.js/style.css mudam: o navegador baixa a versão nova e guarda a antiga em cache."""
    pasta = Path(__file__).parent / "static"
    try:
        return str(int(max(f.stat().st_mtime for f in pasta.iterdir() if f.is_file())))
    except (OSError, ValueError):
        return "1"


_VERSAO_ESTATICOS = _versao_estaticos()


@bp.app_context_processor
def contexto_global():
    ambiente = None
    cota = None
    cont = None
    if getattr(g, "conta", None):
        db = get_db()
        try:
            cont = servico.estado_contingencia(db)
        except Exception:   # o aviso nunca pode derrubar uma página
            cont = None
        row = db.execute("SELECT ambiente FROM empresa WHERE id = 1").fetchone()
        ambiente = row["ambiente"] if row else None
        cota = tenant.uso(db)
        espaco = tenant.uso_espaco()
    else:
        espaco = None
    return {"T": T, "NOTA_STATUS": T.NOTA_STATUS, "ambiente_atual": ambiente, "cota": cota, "cont": cont, "espaco": espaco,
            "somente_leitura": getattr(g, "somente_leitura", False), "asset_v": _VERSAO_ESTATICOS}


@bp.app_template_filter("brl")
def filtro_brl(valor, casas=2):
    try:
        texto = f"{Decimal(str(valor)):,.{int(casas)}f}"
    except (InvalidOperation, ValueError):
        return str(valor)
    return texto.replace(",", "X").replace(".", ",").replace("X", ".")


@bp.app_template_filter("data_br")
def filtro_data_br(iso, com_hora=True):
    if not iso:
        return ""
    try:
        d = datetime.fromisoformat(str(iso))
    except ValueError:
        return str(iso)
    return d.strftime("%d/%m/%Y %H:%M" if com_hora else "%d/%m/%Y")


@bp.app_errorhandler(400)
@bp.app_errorhandler(404)
@bp.app_errorhandler(413)
@bp.app_errorhandler(500)
def erro_http(e):
    codigo = getattr(e, "code", 500)
    mensagem = {404: "Página não encontrada.", 413: "Arquivo grande demais (máximo 10 MB)."}.get(
        codigo, getattr(e, "description", None) or "Erro inesperado.")
    if codigo == 500:
        mensagem = "Erro interno. Veja os logs do servidor."
    return render_template("erro.html", codigo=codigo, mensagem=mensagem), codigo


@bp.get("/healthz")
def healthz():
    return {"ok": True}


@bp.get("/_uso")
def uso_json():
    """Uso do mês (consultado pelo Turbo Prospect na tela do plano)."""
    return jsonify({**tenant.uso(get_db()), "espaco": tenant.uso_espaco(forcar=True)})


@bp.route("/login", methods=["GET", "POST"])
@bp.post("/logout")
def sem_login():
    """O login é o do Turbo Prospect."""
    return redirect(url_for("main.index"))


# ----------------------------------------------------------------------------------------
# Painel
# ----------------------------------------------------------------------------------------
@bp.get("/")
@login_required
def index():
    db = get_db()
    empresa = servico.carregar_empresa(db)
    avisos = []
    obrigatorios = ["cnpj", "razao_social", "ie", "logradouro", "numero", "bairro",
                    "cod_municipio", "municipio", "uf", "cep"]
    if any(not (empresa.get(c) or "").strip() for c in obrigatorios):
        avisos.append(("Complete os dados da empresa em Configurações.", "main.empresa_form"))
    if not empresa["cert_arquivo"]:
        avisos.append(("Envie o certificado digital A1.", "main.empresa_form"))
    elif empresa["cert_validade"]:
        validade = datetime.fromisoformat(empresa["cert_validade"])
        dias = (validade - datetime.now(timezone.utc)).days
        if dias < 0:
            avisos.append(("O certificado digital está vencido.", "main.empresa_form"))
        elif dias <= 30:
            avisos.append((f"O certificado digital vence em {dias} dia(s).", "main.empresa_form"))
    contagem = {r["status"]: r["n"] for r in db.execute(
        "SELECT status, COUNT(*) n FROM notas WHERE ambiente = ? OR ambiente IS NULL GROUP BY status",
        (empresa["ambiente"],))}
    ultimas = db.execute(
        "SELECT n.*, c.nome cliente_nome FROM notas n LEFT JOIN clientes c ON c.id = n.cliente_id "
        "ORDER BY n.id DESC LIMIT 8").fetchall()
    # Convite aos clientes que chegaram pelo app da Nuvemshop: conhecer o restante do Turbo Prospect.
    convite = (importador.carregar_config(db, "nuvemshop").get("via_app")
               and catalogo.ler_ajuste(db, "convite_turbo_oculto") != "1")
    return render_template("index.html", empresa=empresa, avisos=avisos, contagem=contagem,
                           ultimas=ultimas, convite=bool(convite), turbo_url=request.host_url)


@bp.post("/convite/ocultar")
@login_required
def convite_ocultar():
    db = get_db()
    catalogo.gravar_ajuste(db, "convite_turbo_oculto", "1")
    db.commit()
    return redirect(url_for("main.index"))


# ----------------------------------------------------------------------------------------
# Empresa e certificado
# ----------------------------------------------------------------------------------------
@bp.get("/empresa")
@login_required
def empresa_legado():
    return redirect(url_for("main.empresa_form"))


def _produtos_incompativeis(db, crt: str) -> int:
    """Produtos ativos cujo CSOSN/CST não existe no regime informado."""
    validos = [c for c, _ in (T.ICMS_SIMPLES if crt in ("1", "2") else T.ICMS_NORMAL)]
    marcas = ",".join("?" * len(validos))
    return db.execute(f"SELECT COUNT(*) n FROM produtos WHERE ativo = 1 AND cst_icms NOT IN ({marcas})",
                      validos).fetchone()["n"]


@bp.get("/configuracoes")
@login_required
def empresa_form():
    db = get_db()
    empresa = servico.carregar_empresa(db)
    autorizador = empresa["autorizador"] or autorizador_da_uf(empresa["uf"] or "")
    personalizadas = servico.urls_personalizadas(db, tenant.cfg())
    urls = {amb: listar_urls(autorizador, amb, personalizadas) for amb in ("1", "2")}
    alteradas = {amb: {s for s, u in urls[amb].items() if u != sefaz_padrao(autorizador, amb).get(s, "")}
                 for amb in ("1", "2")}
    return render_template(
        "empresa.html", e=empresa, autorizadores=AUTORIZADORES_OPCOES,
        autorizador_efetivo=autorizador, url_verificada=autorizador in VERIFICADOS,
        url_cadastrada=all(urls["2"].values()) and all(urls["1"].values()),
        urls=urls, alteradas=alteradas, servicos=SERVICOS,
        cont=servico.estado_contingencia(db, empresa), svc_opcoes=CONTINGENCIAS,
        autorizador_svc=servico.autorizador_svc(db, empresa),
        svc_escolhido=catalogo.ler_ajuste(db, "contingencia_autorizador"),
        cadeia_ok=tls.tem_cadeia(current_app.config["DATA_DIR"]),
        ultimo=servico.ultimo_numero(db, empresa["ambiente"], empresa["serie"]),
        tem_logo=logo.existe(), logo_versao=logo.versao())


@bp.post("/configuracoes/sefaz")
@login_required
def configuracoes_sefaz():
    """Salva endereços da SEFAZ alterados (vazio ou igual ao de fábrica = volta ao padrão)."""
    db = get_db()
    empresa = servico.carregar_empresa(db)
    aut = empresa["autorizador"] or autorizador_da_uf(empresa["uf"] or "")
    erros, gravar, apagar = [], [], []
    for amb in ("1", "2"):
        de_fabrica = sefaz_padrao(aut, amb)
        for srv in SERVICOS:
            valor = _f(f"url_{amb}_{srv}")
            if not valor or valor == de_fabrica.get(srv):
                apagar.append((aut, amb, srv))
                continue
            p = urlparse(valor)
            if p.scheme != "https" or not p.hostname or not p.hostname.endswith(".gov.br"):
                erros.append(f"{srv} (ambiente {amb}): informe um endereço https de um site .gov.br "
                             "(o certificado digital só deve ser apresentado à SEFAZ).")
            else:
                gravar.append((aut, amb, srv, valor))
    if erros:
        _flash_erros(erros)
        return redirect(url_for("main.empresa_form") + "#sefaz")
    db.executemany("DELETE FROM sefaz_urls WHERE autorizador = ? AND ambiente = ? AND servico = ?", apagar)
    db.executemany("INSERT INTO sefaz_urls (autorizador, ambiente, servico, url) VALUES (?, ?, ?, ?) "
                   "ON CONFLICT (autorizador, ambiente, servico) DO UPDATE SET url = excluded.url", gravar)
    db.commit()
    flash("Endereços da SEFAZ salvos. Use \"Testar conexão\" para conferir.", "ok")
    return redirect(url_for("main.empresa_form") + "#sefaz")


@bp.post("/configuracoes")
@login_required
def empresa_salvar():
    db = get_db()
    atual = servico.carregar_empresa(db)
    erros = []
    cnpj = normalizar_cnpj(_f("cnpj"))
    if not validar_cnpj(cnpj):
        erros.append("CNPJ inválido.")
    uf = _f("uf").upper()
    if uf not in T.UF_CODIGO:
        erros.append("Selecione a UF.")
    if _f("crt") not in ("1", "2", "3"):
        erros.append("Selecione o regime tributário.")
    if not _f("razao_social"):
        erros.append("Informe a razão social.")
    if len(so_digitos(_f("cod_municipio"))) != 7:
        erros.append("O código do município (IBGE) deve ter 7 dígitos.")
    if len(so_digitos(_f("cep"))) != 8:
        erros.append("O CEP deve ter 8 dígitos.")
    if not so_digitos(_f("ie")):
        erros.append("Informe a Inscrição Estadual (somente números).")
    ambiente = _f("ambiente") if _f("ambiente") in ("1", "2") else "2"
    if ambiente == "1" and atual["ambiente"] != "1" and not request.form.get("confirmar_producao"):
        erros.append("Para ativar a PRODUÇÃO marque a confirmação: notas emitidas têm valor fiscal.")
    serie = so_digitos(_f("serie")) or "1"
    if not 1 <= int(serie) <= 999:
        erros.append("Série deve estar entre 1 e 999.")
    ultimo = None
    if _f("ultimo_numero") != "":
        if not _f("ultimo_numero").isdigit():
            erros.append("Último número emitido deve ser um número inteiro.")
        else:
            ultimo = int(_f("ultimo_numero"))
    if erros:
        _flash_erros(erros)
        return redirect(url_for("main.empresa_form"))

    autorizador = _f("autorizador")
    if autorizador not in AUTORIZADORES_OPCOES:
        autorizador = ""
    db.execute(
        "UPDATE empresa SET cnpj=?, razao_social=?, nome_fantasia=?, ie=?, im=?, cnae=?, crt=?, "
        "logradouro=?, numero=?, complemento=?, bairro=?, cod_municipio=?, municipio=?, uf=?, "
        "cep=?, fone=?, email=?, ambiente=?, serie=?, autorizador=?, nat_op_padrao=?, "
        "resp_tec_cnpj=?, resp_tec_contato=?, resp_tec_email=?, resp_tec_fone=? WHERE id=1",
        (cnpj, limpar_texto(_f("razao_social"), 60), limpar_texto(_f("nome_fantasia"), 60),
         so_digitos(_f("ie")), so_digitos(_f("im")), so_digitos(_f("cnae")), _f("crt"),
         limpar_texto(_f("logradouro"), 60), limpar_texto(_f("numero"), 60),
         limpar_texto(_f("complemento"), 60), limpar_texto(_f("bairro"), 60),
         so_digitos(_f("cod_municipio")), limpar_texto(_f("municipio"), 60), uf,
         so_digitos(_f("cep")), so_digitos(_f("fone")), limpar_texto(_f("email"), 60), ambiente,
         serie, autorizador, limpar_texto(_f("nat_op_padrao"), 60) or "VENDA DE MERCADORIA",
         normalizar_cnpj(_f("resp_tec_cnpj")), limpar_texto(_f("resp_tec_contato"), 60),
         limpar_texto(_f("resp_tec_email"), 60), so_digitos(_f("resp_tec_fone"))))
    db.commit()
    if ultimo is not None:
        servico.definir_ultimo_numero(db, ambiente, serie, ultimo)
    flash("Configurações salvas.", "ok")
    novo_crt = _f("crt")
    if novo_crt != atual["crt"]:
        nomes = dict(T.CRT)
        flash(f"Regime tributário alterado para: {nomes[novo_crt]}. Rascunhos já salvos guardam os dados "
              "fiscais dos produtos da época: abra e salve de novo para atualizar.", "aviso")
        n = _produtos_incompativeis(db, novo_crt)
        if n:
            tipo = "CSOSN" if novo_crt in ("1", "2") else "CST"
            flash(f"{n} produto(s) ativo(s) têm {tipo} do ICMS incompatível com o novo regime. "
                  "Edite-os em Produtos antes de emitir.", "erro")
        if novo_crt == "3":
            flash("Atenção: no regime normal este sistema cobre só o básico (CST 00/40/41/50). "
                  "ST, DIFAL e IPI não estão implementados.", "aviso")
    return redirect(url_for("main.empresa_form"))


@bp.post("/configuracoes/certificado")
@login_required
def empresa_certificado():
    db = get_db()
    empresa = servico.carregar_empresa(db)
    arquivo = request.files.get("certificado")
    senha = request.form.get("senha_certificado", "")
    if not arquivo or not arquivo.filename or not senha:
        flash("Escolha o arquivo do certificado (.pfx/.p12) e informe a senha.", "erro")
        return redirect(url_for("main.empresa_form"))
    try:
        cert = servico.validar_certificado_upload(arquivo.read(), senha, empresa)
    except servico.ErroNegocio as exc:
        flash(str(exc), "erro")
        return redirect(url_for("main.empresa_form"))
    # grava o .pfx original (já protegido pela senha) e a senha criptografada
    import os
    destino = tenant.cfg()["CERT_DIR"] / "empresa.pfx"
    arquivo.stream.seek(0)
    destino.write_bytes(arquivo.read())
    os.chmod(destino, 0o600)
    db.execute("UPDATE empresa SET cert_arquivo=?, cert_senha_enc=?, cert_titular=?, cert_cnpj=?, "
               "cert_validade=? WHERE id=1",
               ("empresa.pfx", security.cifrar(senha), cert.titular, cert.cnpj or "",
                cert.validade_fim.isoformat()))
    db.commit()
    flash(f"Certificado salvo: {cert.titular} (válido até {cert.validade_fim:%d/%m/%Y}).", "ok")
    return redirect(url_for("main.empresa_form"))


# ----------------------------------------------------------------------------------------
# Logotipo impresso no DANFE (um por conta)
# ----------------------------------------------------------------------------------------
@bp.get("/configuracoes/logo.png")
@login_required
def logo_imagem():
    dados = logo.ler()
    if not dados:
        abort(404)
    return Response(dados, mimetype="image/png", headers={"Cache-Control": "private, no-cache"})


@bp.post("/configuracoes/logo")
@login_required
def logo_enviar():
    arquivo = request.files.get("logo")
    if not arquivo or not arquivo.filename:
        flash("Escolha uma imagem (PNG, JPG ou WEBP).", "erro")
        return redirect(url_for("main.empresa_form") + "#logotipo")
    try:
        logo.salvar(arquivo.read(logo.TAMANHO_MAX + 1))
    except logo.LogoInvalido as exc:
        flash(str(exc), "erro")
    else:
        flash("Logotipo salvo. Ele passa a sair no topo do DANFE.", "ok")
    return redirect(url_for("main.empresa_form") + "#logotipo")


@bp.post("/configuracoes/logo/remover")
@login_required
def logo_remover():
    logo.remover()
    flash("Logotipo removido. O DANFE volta ao formato sem logotipo.", "ok")
    return redirect(url_for("main.empresa_form") + "#logotipo")


@bp.post("/configuracoes/cadeia")
@login_required
def empresa_cadeia():
    """Instala a cadeia de certificados ICP-Brasil: baixa do ITI ou usa o arquivo enviado."""
    pasta = current_app.config["DATA_DIR"]
    arquivo = request.files.get("cadeia")
    try:
        if arquivo and arquivo.filename:
            n = tls.salvar_cadeia(pasta, tls.extrair_certificados(arquivo.read(), arquivo.filename))
        else:
            n = tls.baixar_cadeia(pasta)
        flash(f"Cadeia ICP-Brasil instalada ({n} certificados). Agora use \"Testar conexão\".", "ok")
    except tls.CadeiaErro as exc:
        flash(str(exc), "erro")
    return redirect(url_for("main.empresa_form") + "#certificado")


@bp.post("/contingencia")
@login_required
def contingencia_salvar():
    modo = _f("modo")
    svc = _f("svc")
    try:
        servico.definir_contingencia(get_db(), modo, svc)
    except servico.ErroNegocio as exc:
        flash(str(exc), "erro")
    else:
        flash({"auto": "Contingência automática ativada: o emissor testa a SEFAZ e usa a SVC sozinho quando preciso.",
               "manual": "Contingência FORÇADA: todas as notas vão pela SVC até você voltar ao modo automático.",
               "desligada": "Contingência desligada: se a SEFAZ cair, a emissão falha e a nota fica como rascunho."}[modo],
              "ok" if modo != "manual" else "aviso")
    return redirect(url_for("main.empresa_form") + "#contingencia")


@bp.post("/contingencia/verificar")
@login_required
def contingencia_verificar():
    try:
        r = servico.verificar_sefaz(get_db(), tenant.cfg())
    except servico.ErroNegocio as exc:
        flash(str(exc), "erro")
    else:
        for rotulo, x in (("SEFAZ normal", r["normal"]), ("Contingência", r["svc"])):
            flash(f"{rotulo} ({x.get('autorizador', '')}): {'no ar' if x['online'] else 'FORA DO AR'} - {x['motivo']}",
                  "ok" if x["online"] else "erro")
    return redirect(url_for("main.empresa_form") + "#contingencia")


@bp.post("/configuracoes/testar")
@login_required
def empresa_testar():
    try:
        r = servico.testar_conexao(get_db(), tenant.cfg())
        categoria = "ok" if r["cstat"] == "107" else "aviso"
        flash(f"SEFAZ ({r['autorizador']}) respondeu: {r['cstat']} - {r['xmotivo']}", categoria)
    except servico.ErroNegocio as exc:
        flash(str(exc), "erro")
    return redirect(url_for("main.empresa_form"))


# ----------------------------------------------------------------------------------------
# CEP (preenche endereço e código IBGE do município)
# ----------------------------------------------------------------------------------------
@bp.get("/api/cep/<cep>")
@login_required
def api_cep(cep):
    cep = so_digitos(cep)
    if len(cep) != 8:
        return jsonify(erro="CEP inválido."), 400
    try:
        dados = requests.get(f"https://viacep.com.br/ws/{cep}/json/", timeout=5).json()
    except Exception:
        return jsonify(erro="Não foi possível consultar o CEP agora."), 502
    if dados.get("erro"):
        return jsonify(erro="CEP não encontrado."), 404
    return jsonify(logradouro=dados.get("logradouro", ""), bairro=dados.get("bairro", ""),
                   municipio=dados.get("localidade", ""), uf=dados.get("uf", ""),
                   cod_municipio=dados.get("ibge", ""))


# ----------------------------------------------------------------------------------------
# Busca por digitação (campos Cliente e Produto da nota): devolve só os primeiros resultados,
# então a tela continua leve mesmo com dezenas de milhares de cadastros.
# ----------------------------------------------------------------------------------------
LIMITE_BUSCA = 50


def _termos(q: str) -> list[str]:
    """Palavras da busca. Aceita colar o rótulo da lista: 'Nome (12345678909)' -> 'nome', '12345678909'."""
    return [t for t in re.sub(r"[()\[\],;]", " ", sem_acento(q)).split() if t][:8]


@bp.get("/api/busca/clientes")
@login_required
def api_busca_clientes():
    q = request.args.get("q", "").strip()[:100]
    where, args = [], []
    for t in _termos(q):
        dig = so_digitos(t)
        cond = "sem_acento(nome) LIKE ?"
        args.append(f"%{t}%")
        if len(dig) >= 3 and len(dig) == len(re.sub(r"[.\-/]", "", t)):   # CPF/CNPJ com ou sem pontuação
            cond = f"({cond} OR documento LIKE ?)"
            args.append(f"%{dig}%")
        where.append(cond)
    sql = "SELECT id, nome, documento FROM clientes"
    if where:
        sql += " WHERE " + " AND ".join(where)
    primeiro = sem_acento(q)
    sql += " ORDER BY (sem_acento(nome) LIKE ?) DESC, nome LIMIT ?"
    linhas = get_db().execute(sql, [*args, primeiro + "%", LIMITE_BUSCA + 1]).fetchall()
    return jsonify(
        itens=[{"id": r["id"], "rotulo": f"{r['nome']} ({r['documento']})"} for r in linhas[:LIMITE_BUSCA]],
        mais=len(linhas) > LIMITE_BUSCA)


@bp.get("/api/busca/produtos")
@login_required
def api_busca_produtos():
    q = request.args.get("q", "").strip()[:100]
    where, args = [], []
    for t in _termos(q):
        where.append("(sem_acento(codigo) LIKE ? OR sem_acento(descricao) LIKE ? OR ncm LIKE ? OR ean LIKE ?)")
        args += [f"%{t}%", f"%{t}%", f"%{so_digitos(t) or t}%", f"%{so_digitos(t) or t}%"]
    sql = "SELECT * FROM produtos"
    if where:
        sql += " WHERE " + " AND ".join(where)
    primeiro = sem_acento(q)
    sql += " ORDER BY ativo DESC, (sem_acento(descricao) LIKE ? OR sem_acento(codigo) LIKE ?) DESC, descricao LIMIT ?"
    linhas = get_db().execute(sql, [*args, primeiro + "%", primeiro + "%", LIMITE_BUSCA + 1]).fetchall()
    return jsonify(
        itens=[{"id": r["id"], "preco": r["preco"],
                "fiscal": {c: r[c] for c in ("descricao", "ncm", "cest", "ean", "cfop", "unidade", "origem",
                                              "cst_icms", "aliq_icms")},
                "rotulo": f"{r['codigo']} - {r['descricao']}{'' if r['ativo'] else ' (inativo)'}"}
               for r in linhas[:LIMITE_BUSCA]],
        mais=len(linhas) > LIMITE_BUSCA)


# ----------------------------------------------------------------------------------------
# Produtos
# ----------------------------------------------------------------------------------------
@bp.get("/produtos")
@login_required
def produtos():
    q = request.args.get("q", "").strip()
    so_pend = request.args.get("filtro") == "pendentes"
    db = get_db()
    onde, args = [], []
    if q:
        onde.append("(codigo LIKE ? OR descricao LIKE ? OR ncm LIKE ?)")
        args = [f"%{q}%"] * 3
    if so_pend:
        onde.append("pendente = 1")
    sql = "SELECT * FROM produtos" + (" WHERE " + " AND ".join(onde) if onde else "")
    sql += " ORDER BY pendente DESC, ativo DESC, descricao LIMIT 500"
    n_pend = db.execute("SELECT COUNT(*) FROM produtos WHERE pendente = 1").fetchone()[0]
    n_sem_ncm = db.execute("SELECT COUNT(*) FROM produtos WHERE ncm = '' OR ncm IS NULL").fetchone()[0]
    n_dup = len(catalogo.grupos_duplicados(db))
    return render_template("produtos.html", produtos=db.execute(sql, args).fetchall(), q=q,
                           so_pend=so_pend, n_pend=n_pend, n_sem_ncm=n_sem_ncm, n_dup=n_dup,
                           ncm_padrao=catalogo.ncm_padrao(db),
                           por_descricao=catalogo.reconhecer_por_descricao(db),
                           crt=servico.carregar_empresa(db)["crt"])


_CAMPOS_LOTE = ("ncm", "cest", "unidade", "origem", "cfop", "cst_icms", "aliq_icms",
                "cst_pis", "aliq_pis", "cst_cofins", "aliq_cofins")


@bp.post("/produtos/lote")
@login_required
def produtos_lote():
    """Preenche os mesmos campos em vários produtos de uma vez (ex.: NCM em todos que estão sem)."""
    db = get_db()
    crt = servico.carregar_empresa(db)["crt"]
    campos, erros = catalogo.validar_lote({c: _f(c) for c in _CAMPOS_LOTE}, crt)
    if not campos:
        erros.append("Preencha pelo menos um campo para aplicar.")
    escopo = _f("escopo")
    q = _f("q")
    if escopo == "marcados":
        ids = [int(x) for x in request.form.getlist("ids") if x.isdigit()]
        if not ids:
            erros.append("Marque os produtos que vão receber a alteração.")
    elif escopo == "sem_ncm":
        ids = [r["id"] for r in db.execute("SELECT id FROM produtos WHERE ncm = '' OR ncm IS NULL")]
    elif escopo == "pendentes":
        ids = [r["id"] for r in db.execute("SELECT id FROM produtos WHERE pendente = 1")]
    elif escopo == "busca":
        onde, args = [], []
        if q:
            onde.append("(codigo LIKE ? OR descricao LIKE ? OR ncm LIKE ?)")
            args = [f"%{q}%"] * 3
        if _f("filtro") == "pendentes":
            onde.append("pendente = 1")
        ids = [r["id"] for r in db.execute(
            "SELECT id FROM produtos" + (" WHERE " + " AND ".join(onde) if onde else ""), args)]
    else:
        ids = []
        erros.append("Escolha em quais produtos aplicar.")
    if erros:
        for e in erros:
            flash(e, "erro")
        return redirect(url_for("main.produtos", q=q or None, filtro=_f("filtro") or None))
    n = catalogo.aplicar_lote(db, ids, campos, crt, so_vazios=_f("so_vazios") == "1")
    db.commit()
    flash(f"{n} produto(s) atualizado(s) em lote.", "ok")
    return redirect(url_for("main.produtos", q=q or None, filtro=_f("filtro") or None))


@bp.post("/produtos/ajustes")
@login_required
def produtos_ajustes():
    """NCM padrão da importação e se reconhece produto repetido pela descrição."""
    db = get_db()
    ncm = so_digitos(_f("ncm_padrao"))
    if ncm and len(ncm) != 8:
        flash("O NCM padrão deve ter 8 dígitos.", "erro")
        return redirect(url_for("main.produtos"))
    catalogo.gravar_ajuste(db, "ncm_padrao", ncm)
    catalogo.gravar_ajuste(db, "reconhecer_descricao", "1" if _f("reconhecer_descricao") == "1" else "0")
    db.commit()
    flash("Ajustes salvos.", "ok")
    return redirect(request.referrer and url_for("main.produtos") or url_for("main.produtos"))


@bp.route("/produtos/duplicados", methods=["GET", "POST"])
@login_required
def produtos_duplicados():
    """Junta produtos repetidos (criados pelas importações antigas): fica o mais completo, as notas são religadas."""
    db = get_db()
    crt = servico.carregar_empresa(db)["crt"]
    if request.method == "POST":
        grupos = catalogo.grupos_duplicados(db)
        marcados = {int(x) for x in request.form.getlist("grupo") if x.isdigit()}
        removidos = 0
        for g in grupos:
            if g[0]["id"] in marcados:
                removidos += catalogo.unificar(db, [r["id"] for r in g], crt)
        db.commit()
        flash(f"{removidos} produto(s) repetido(s) unificado(s). Os códigos antigos continuam sendo reconhecidos.", "ok")
        return redirect(url_for("main.produtos_duplicados"))
    return render_template("produtos_duplicados.html", grupos=catalogo.grupos_duplicados(db))


def _ler_produto():
    erros = []
    crt = servico.carregar_empresa(get_db())["crt"]
    d = {
        "codigo": limpar_texto(_f("codigo"), 60), "descricao": limpar_texto(_f("descricao"), 120),
        "ncm": so_digitos(_f("ncm")), "cest": so_digitos(_f("cest")), "ean": so_digitos(_f("ean")),
        "unidade": limpar_texto(_f("unidade"), 6).upper() or "UN", "origem": _f("origem") or "0",
        "cfop": so_digitos(_f("cfop")), "cst_icms": _f("cst_icms"),
        "cst_pis": _f("cst_pis") or "49", "cst_cofins": _f("cst_cofins") or "49",
    }
    d["preco"] = _dec("preco", "Preço", erros)
    d["aliq_icms"] = _dec("aliq_icms", "Alíquota ICMS", erros)
    d["aliq_pis"] = _dec("aliq_pis", "Alíquota PIS", erros)
    d["aliq_cofins"] = _dec("aliq_cofins", "Alíquota COFINS", erros)
    if not d["codigo"]:
        erros.append("Informe o código (SKU).")
    if not d["descricao"]:
        erros.append("Informe a descrição.")
    if len(d["ncm"]) != 8:
        erros.append("NCM deve ter 8 dígitos.")
    if d["cest"] and len(d["cest"]) != 7:
        erros.append("CEST deve ter 7 dígitos (ou ficar vazio).")
    if d["ean"] and len(d["ean"]) not in (8, 12, 13, 14):
        erros.append("GTIN/EAN deve ter 8, 12, 13 ou 14 dígitos (ou ficar vazio).")
    if len(d["cfop"]) != 4:
        erros.append("CFOP deve ter 4 dígitos.")
    validos = [c for c, _ in (T.ICMS_SIMPLES if crt in ("1", "2") else T.ICMS_NORMAL)]
    if d["cst_icms"] not in validos:
        erros.append(f"CST/CSOSN do ICMS deve ser um de: {', '.join(validos)}.")
    return d, erros


@bp.route("/produtos/novo", methods=["GET", "POST"])
@bp.route("/produtos/<int:pid>", methods=["GET", "POST"])
@login_required
def produto_form(pid=None):
    db = get_db()
    empresa = servico.carregar_empresa(db)
    atual = None
    if pid:
        atual = db.execute("SELECT * FROM produtos WHERE id = ?", (pid,)).fetchone()
        if atual is None:
            abort(404)
    if request.method == "POST":
        d, erros = _ler_produto()
        incompleto = _f("incompleto") == "1"
        if incompleto and not d["codigo"] and d["descricao"]:
            d["codigo"] = importacao._codigo_automatico(d["descricao"])
            erros = [e for e in erros if not e.startswith("Informe o código")]
        if not erros or (incompleto and d["codigo"]):
            dup = db.execute("SELECT id FROM produtos WHERE codigo = ? AND id != ?",
                             (d["codigo"], pid or 0)).fetchone()
            if dup:
                erros = erros + ["Já existe um produto com este código."]
                incompleto = False
        if erros and not incompleto:
            _flash_erros(erros)
            return render_template("produto_form.html", p=d, pid=pid, crt=empresa["crt"])
        if erros:      # "salvar incompleto": grava e deixa marcado como pendente
            d["descricao"] = d["descricao"] or d["codigo"]
        d["pendente"] = 1 if erros else 0
        d["pendencias"] = " | ".join(erros)[:900]
        cols = list(d)
        if pid:
            db.execute(f"UPDATE produtos SET {', '.join(c + '=?' for c in cols)} WHERE id=?",
                       [*d.values(), pid])
        else:
            db.execute(f"INSERT INTO produtos ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                       list(d.values()))
        db.commit()
        flash("Produto salvo como INCOMPLETO. Falta: " + " ".join(erros) if erros else "Produto salvo.",
              "aviso" if erros else "ok")
        return redirect(url_for("main.produtos"))
    padrao = dict(atual) if atual else {
        "unidade": "UN", "origem": "0", "cfop": "5102", "cst_pis": "49", "cst_cofins": "49",
        "cst_icms": "102" if empresa["crt"] in ("1", "2") else "00", "aliq_icms": "0",
        "aliq_pis": "0", "aliq_cofins": "0", "preco": "0.00"}
    return render_template("produto_form.html", p=padrao, pid=pid, crt=empresa["crt"],
                           pendencias=(atual["pendencias"] if atual and atual["pendente"] else ""))


@bp.post("/produtos/<int:pid>/ativo")
@login_required
def produto_ativo(pid):
    db = get_db()
    db.execute("UPDATE produtos SET ativo = 1 - ativo WHERE id = ?", (pid,))
    db.commit()
    return redirect(url_for("main.produtos"))


# ----------------------------------------------------------------------------------------
# Clientes
# ----------------------------------------------------------------------------------------
@bp.get("/clientes")
@login_required
def clientes():
    q = request.args.get("q", "").strip()
    so_pend = request.args.get("filtro") == "pendentes"
    db = get_db()
    onde, args = [], []
    if q:
        onde.append("(nome LIKE ? OR documento LIKE ?)")
        args = [f"%{q}%", f"%{so_digitos(q) or q}%"]
    if so_pend:
        onde.append("pendente = 1")
    sql = "SELECT * FROM clientes" + (" WHERE " + " AND ".join(onde) if onde else "")
    sql += " ORDER BY pendente DESC, nome LIMIT 500"
    n_pend = db.execute("SELECT COUNT(*) FROM clientes WHERE pendente = 1").fetchone()[0]
    return render_template("clientes.html", clientes=db.execute(sql, args).fetchall(), q=q,
                           so_pend=so_pend, n_pend=n_pend)


@bp.route("/clientes/novo", methods=["GET", "POST"])
@bp.route("/clientes/<int:cid>", methods=["GET", "POST"])
@login_required
def cliente_form(cid=None):
    db = get_db()
    atual = None
    if cid:
        atual = db.execute("SELECT * FROM clientes WHERE id = ?", (cid,)).fetchone()
        if atual is None:
            abort(404)
    if request.method == "POST":
        erros = []
        d = {
            "documento": normalizar_cnpj(_f("documento")), "nome": limpar_texto(_f("nome"), 60),
            "ind_ie_dest": _f("ind_ie_dest") if _f("ind_ie_dest") in ("1", "2", "9") else "9",
            "ie": so_digitos(_f("ie")), "email": limpar_texto(_f("email"), 60),
            "fone": so_digitos(_f("fone")), "logradouro": limpar_texto(_f("logradouro"), 60),
            "numero": limpar_texto(_f("numero"), 60), "complemento": limpar_texto(_f("complemento"), 60),
            "bairro": limpar_texto(_f("bairro"), 60), "cod_municipio": so_digitos(_f("cod_municipio")),
            "municipio": limpar_texto(_f("municipio"), 60), "uf": _f("uf").upper(),
            "cep": so_digitos(_f("cep")),
        }
        if not validar_documento(d["documento"]):
            erros.append("CPF/CNPJ inválido.")
        if not d["nome"]:
            erros.append("Informe o nome.")
        for campo, rotulo in [("logradouro", "logradouro"), ("numero", "número"),
                              ("bairro", "bairro"), ("municipio", "município")]:
            if not d[campo]:
                erros.append(f"Informe o {rotulo}.")
        if len(d["cod_municipio"]) != 7:
            erros.append("Código do município (IBGE) deve ter 7 dígitos (use o botão de buscar CEP).")
        if len(d["cep"]) != 8:
            erros.append("CEP deve ter 8 dígitos.")
        if d["uf"] not in T.UF_CODIGO:
            erros.append("Selecione a UF.")
        if d["ind_ie_dest"] == "1" and not d["ie"]:
            erros.append("Contribuinte do ICMS precisa de Inscrição Estadual.")
        if d["email"] and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", d["email"]):
            erros.append("E-mail inválido.")
        incompleto = _f("incompleto") == "1" and bool(d["nome"] or d["documento"])
        if erros and not incompleto:
            _flash_erros(erros)
            return render_template("cliente_form.html", c=d, cid=cid)
        d["nome"] = d["nome"] or "(SEM NOME)"
        if d["uf"] not in T.UF_CODIGO:
            d["uf"] = ""
        d["pendente"] = 1 if erros else 0
        d["pendencias"] = " | ".join(erros)[:900]
        cols = list(d)
        if cid:
            db.execute(f"UPDATE clientes SET {', '.join(c + '=?' for c in cols)} WHERE id=?",
                       [*d.values(), cid])
        else:
            db.execute(f"INSERT INTO clientes ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                       list(d.values()))
        db.commit()
        flash("Cliente salvo como INCOMPLETO. Falta: " + " ".join(erros) if erros else "Cliente salvo.",
              "aviso" if erros else "ok")
        return redirect(url_for("main.clientes"))
    padrao = dict(atual) if atual else {"ind_ie_dest": "9"}
    return render_template("cliente_form.html", c=padrao, cid=cid,
                           pendencias=(atual["pendencias"] if atual and atual["pendente"] else ""))


# ----------------------------------------------------------------------------------------
# Importação de clientes (CSV/Excel) e produtos (CSV/Excel)
# ----------------------------------------------------------------------------------------
_IMPORTACAO = {
    "produto": {"titulo": "Importar produtos", "lista": "main.produtos", "rota": "main.produtos_importar",
                "grupo": "produtos", "campos": importacao.CAMPOS_PRODUTO, "chave": "código (SKU)"},
    "cliente": {"titulo": "Importar clientes", "lista": "main.clientes", "rota": "main.clientes_importar",
                "grupo": "clientes", "campos": importacao.CAMPOS_CLIENTE, "chave": "CPF/CNPJ"},
}


def _tela_importacao(tipo, resultado=None):
    return render_template("importar.html", tipo=tipo, cfg=_IMPORTACAO[tipo], res=resultado,
                           limite=importacao.MAX_LINHAS, ncm_padrao=catalogo.ncm_padrao(get_db()))


def _importar(tipo):
    if request.method == "GET":
        return _tela_importacao(tipo)
    arquivo = request.files.get("arquivo")
    if not arquivo or not arquivo.filename:
        flash("Escolha o arquivo CSV ou Excel (.xlsx).", "erro")
        return _tela_importacao(tipo)
    try:
        registros, ignoradas = importacao.ler_registros(tipo, arquivo.filename,
                                                        arquivo.read(importacao.TAMANHO_MAX + 1))
    except importacao.ArquivoInvalido as exc:
        flash(str(exc), "erro")
        return _tela_importacao(tipo)
    db = get_db()
    cep_fn = None
    if tipo == "cliente":
        from .integracoes.importador import consultar_cep as cep_fn
    ncm_pad = so_digitos(_f("ncm_padrao")) if tipo == "produto" else ""
    if ncm_pad and len(ncm_pad) != 8:
        flash("O NCM padrão deve ter 8 dígitos; foi ignorado nesta importação.", "erro")
        ncm_pad = ""
    if ncm_pad and _f("simular") != "1":
        catalogo.gravar_ajuste(db, "ncm_padrao", ncm_pad)
    res = importacao.aplicar(
        db, tipo, registros, crt=servico.carregar_empresa(db)["crt"],
        existentes="pular" if _f("existentes") == "pular" else "atualizar",
        simular=_f("simular") == "1", cep_fn=cep_fn, ignoradas=ignoradas, ncm_padrao=ncm_pad,
        por_descricao=catalogo.reconhecer_por_descricao(db))
    return _tela_importacao(tipo, res)


@bp.route("/produtos/importar", methods=["GET", "POST"])
@login_required
def produtos_importar():
    return _importar("produto")


@bp.route("/clientes/importar", methods=["GET", "POST"])
@login_required
def clientes_importar():
    return _importar("cliente")


@bp.get("/<any(produtos,clientes):grupo>/modelo.<any(csv,xlsx):formato>")
@login_required
def modelo_planilha(grupo, formato):
    tipo = "produto" if grupo == "produtos" else "cliente"
    if formato == "csv":
        corpo, mime = importacao.modelo_csv(tipo), "text/csv; charset=utf-8"
    else:
        corpo = importacao.modelo_xlsx(tipo)
        mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    return Response(corpo, mimetype=mime, headers={
        "Content-Disposition": f'attachment; filename="modelo-{grupo}.{formato}"'})


# ----------------------------------------------------------------------------------------
# Notas fiscais
# ----------------------------------------------------------------------------------------
@bp.get("/notas")
@login_required
def notas():
    status = request.args.get("status", "")
    q = request.args.get("q", "").strip()
    sql = ("SELECT n.*, c.nome cliente_nome FROM notas n LEFT JOIN clientes c ON c.id = n.cliente_id "
           "WHERE 1=1")
    args = []
    if status in T.NOTA_STATUS:
        sql += " AND n.status = ?"
        args.append(status)
    if q:
        sql += " AND (c.nome LIKE ? OR CAST(n.numero AS TEXT) = ? OR n.chave LIKE ?)"
        args += [f"%{q}%", q, f"%{q}%"]
    sql += " ORDER BY n.id DESC LIMIT 300"
    return render_template("notas.html", notas=get_db().execute(sql, args).fetchall(),
                           status=status, q=q)


def _ler_nota_form(db):
    erros = []
    d = {
        "cliente_id": int(_f("cliente_id")) if _f("cliente_id").isdigit() else None,
        "nat_op": limpar_texto(_f("nat_op"), 60) or "VENDA DE MERCADORIA",
        "ind_final": _f("ind_final") if _f("ind_final") in ("0", "1") else "1",
        "ind_pres": _f("ind_pres") or "2",
        "ind_intermed": "1" if _f("ind_intermed") == "1" else "0",
        "intermed_cnpj": normalizar_cnpj(_f("intermed_cnpj")),
        "intermed_id": limpar_texto(_f("intermed_id"), 60),
        "mod_frete": _f("mod_frete") or "9", "forma_pagto": _f("forma_pagto") or "99",
        "info_adicional": limpar_texto(_f("info_adicional"), 2000),
    }
    d["valor_frete"] = _dec("valor_frete", "Frete", erros, "0")
    d["valor_desconto"] = _dec("valor_desconto", "Desconto", erros, "0")
    d["valor_outras"] = _dec("valor_outras", "Outras despesas", erros, "0")
    if not d["cliente_id"] or not db.execute("SELECT 1 FROM clientes WHERE id = ?",
                                              (d["cliente_id"],)).fetchone():
        erros.append("Selecione o cliente.")
    if d["ind_intermed"] == "1" and (not validar_cnpj(d["intermed_cnpj"]) or not d["intermed_id"]):
        erros.append("Intermediador: informe CNPJ válido e o identificador cadastrado no intermediador.")

    itens = []
    crt = servico.carregar_empresa(db)["crt"]
    f = request.form
    n = len(f.getlist("produto_id"))

    def col(nome):                                     # listas paralelas (uma entrada por linha de item)
        v = f.getlist(nome)
        return v if len(v) == n else [""] * n
    cols = {c: col("item_" + c) for c in ("descricao", "ncm", "cest", "ean", "cfop", "unidade", "origem",
                                          "cst_icms", "aliq_icms")}
    atualizar = col("item_atualizar")
    for i, (pid, qtd, vun) in enumerate(zip(f.getlist("produto_id"), f.getlist("quantidade"),
                                            f.getlist("valor_unitario"))):
        if not pid.strip():
            continue
        prod = db.execute("SELECT * FROM produtos WHERE id = ?", (pid,)).fetchone() if pid.isdigit() else None
        if prod is None:
            erros.append("Produto não encontrado em um dos itens.")
            continue
        try:
            q, v = parse_decimal(qtd), parse_decimal(vun)
            if q is None or q <= 0:
                erros.append(f"{prod['codigo']}: quantidade deve ser maior que zero.")
            if v is None or v < 0:
                erros.append(f"{prod['codigo']}: valor unitário inválido.")
        except ValueError:
            erros.append(f"{prod['codigo']}: quantidade ou valor inválido.")
            continue
        item = {
            "produto_id": prod["id"], "codigo": prod["codigo"], "descricao": prod["descricao"],
            "ncm": prod["ncm"], "cest": prod["cest"], "ean": prod["ean"], "cfop": prod["cfop"],
            "unidade": prod["unidade"], "quantidade": format(q, "f"), "valor_unitario": format(v, "f"),
            "origem": prod["origem"], "cst_icms": prod["cst_icms"], "aliq_icms": prod["aliq_icms"],
            "cst_pis": prod["cst_pis"], "aliq_pis": prod["aliq_pis"],
            "cst_cofins": prod["cst_cofins"], "aliq_cofins": prod["aliq_cofins"]}
        # correção feita na própria nota: vale para este item e (opcional) para o cadastro do produto
        digitados = {c: cols[c][i].strip() for c in cols
                     if cols[c][i].strip() and cols[c][i].strip() != "None"}
        desc = limpar_texto(digitados.pop("descricao", ""), 120)
        ean = so_digitos(digitados.pop("ean", ""))
        limpos, e = catalogo.validar_lote(digitados, crt)
        if ean and len(ean) not in (8, 12, 13, 14):
            e.append("GTIN/EAN deve ter 8, 12, 13 ou 14 dígitos.")
        erros += [f"{prod['codigo']}: {m}" for m in e]
        if desc:
            limpos["descricao"] = desc
        if ean:
            limpos["ean"] = ean
        mudou = {c: v for c, v in limpos.items() if str(item.get(c) or "") != str(v)}
        if mudou and not e:
            item.update(mudou)
            if atualizar[i] != "0":
                item["_cadastro"] = mudou                 # aplicado ao produto só quando a nota é salva
        itens.append(item)
    if not itens:
        erros.append("Adicione ao menos um item.")
    return d, itens, erros


def _salvar_nota(db, nota_id, d, itens):
    d["total_nf"] = servico.total_nota(itens, d["valor_frete"], d["valor_outras"], d["valor_desconto"])
    if nota_id:
        cols = list(d)
        db.execute(f"UPDATE notas SET {', '.join(c + '=?' for c in cols)} WHERE id=?",
                   [*d.values(), nota_id])
        db.execute("DELETE FROM nota_itens WHERE nota_id = ?", (nota_id,))
    else:
        cols = list(d)
        cur = db.execute(f"INSERT INTO notas ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                         list(d.values()))
        nota_id = cur.lastrowid
    for ordem, it in enumerate(itens, start=1):
        cols = ["nota_id", "ordem", *it]
        db.execute(f"INSERT INTO nota_itens ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
                   [nota_id, ordem, *it.values()])
    db.commit()
    return nota_id


def _tela_nota(db, nota, itens, empresa):
    """Monta o formulário SEM carregar todos os clientes/produtos: só quantos existem e o que já está escolhido."""
    cliente_sel = None
    if nota.get("cliente_id"):
        r = db.execute("SELECT nome, documento FROM clientes WHERE id = ?", (nota["cliente_id"],)).fetchone()
        if r:
            cliente_sel = f"{r['nome']} ({r['documento']})"
    ids = [int(i["produto_id"]) for i in itens if i.get("produto_id")]
    inativos = set()
    if ids:
        marcas = ",".join("?" * len(ids))
        inativos = {r["id"] for r in db.execute(
            f"SELECT id FROM produtos WHERE ativo = 0 AND id IN ({marcas})", ids)}
    itens = [{**i, "rotulo": f"{i['codigo']} - {i['descricao']}"
                              f"{' (inativo)' if i.get('produto_id') in inativos else ''}"} for i in itens]
    return render_template(
        "nota_form.html", nota=nota, itens=itens, empresa=empresa, cliente_sel=cliente_sel,
        total_clientes=db.execute("SELECT COUNT(*) FROM clientes").fetchone()[0],
        total_produtos=db.execute("SELECT COUNT(*) FROM produtos").fetchone()[0])


@bp.route("/notas/nova", methods=["GET", "POST"])
@bp.route("/notas/<int:nota_id>/editar", methods=["GET", "POST"])
@login_required
def nota_form(nota_id=None):
    db = get_db()
    empresa = servico.carregar_empresa(db)

    if nota_id:
        nota, _cli, itens = servico.carregar_nota(db, nota_id)
        if nota["status"] not in ("rascunho", "rejeitada"):
            flash("Só é possível editar rascunhos e notas rejeitadas.", "erro")
            return redirect(url_for("main.nota", nota_id=nota_id))
    else:
        nota, itens = None, []
        origem = request.args.get("duplicar", "")
        if origem.isdigit():
            try:
                nota, _cli, itens = servico.carregar_nota(db, int(origem))
                nota["id"] = None
            except servico.ErroNegocio:
                nota, itens = None, []

    if request.method == "POST":
        d, novos_itens, erros = _ler_nota_form(db)
        if erros:
            _flash_erros(erros)
            nota = {**(nota or {}), **d, "id": nota_id}
            return _tela_nota(db, nota, novos_itens, empresa)
        corrigidos = 0
        for it in novos_itens:
            mudou = it.pop("_cadastro", None)
            if mudou:
                db.execute(f"UPDATE produtos SET {', '.join(c + '=?' for c in mudou)} WHERE id = ?",
                           [*mudou.values(), it["produto_id"]])
                catalogo.reavaliar(db, it["produto_id"], empresa["crt"])
                corrigidos += 1
        nota_id = _salvar_nota(db, nota_id, d, novos_itens)
        if corrigidos:
            flash(f"{corrigidos} produto(s) corrigido(s) também no cadastro: valem para as próximas notas e importações.", "ok")
        flash("Nota salva como rascunho. Revise e clique em Emitir.", "ok")
        return redirect(url_for("main.nota", nota_id=nota_id))

    if nota is None:
        nota = {"nat_op": empresa["nat_op_padrao"] or "VENDA DE MERCADORIA", "ind_final": "1",
                "ind_pres": "2", "ind_intermed": "0", "mod_frete": "9", "forma_pagto": "17",
                "valor_frete": "0.00", "valor_desconto": "0.00", "valor_outras": "0.00"}
    return _tela_nota(db, nota, itens, empresa)


@bp.get("/notas/<int:nota_id>")
@login_required
def nota(nota_id):
    try:
        n, cliente, itens = servico.carregar_nota(get_db(), nota_id)
    except servico.ErroNegocio:
        abort(404)
    return render_template("nota.html", n=n, cliente=cliente, itens=itens)


def _acao(nota_id, funcao):
    try:
        return funcao()
    except DadosInvalidos as exc:
        for e in exc.erros:
            flash(e, "erro")
    except servico.ErroNegocio as exc:
        flash(str(exc), "erro")
    return None


@bp.post("/notas/<int:nota_id>/emitir")
@login_required
def nota_emitir(nota_id):
    db = get_db()
    erro_cota = (tenant.erro_de_cota(db, servico.carregar_empresa(db)["ambiente"])
                 or tenant.erro_de_espaco())
    if erro_cota:
        flash(erro_cota, "erro")
        return redirect(url_for("main.nota", nota_id=nota_id))
    r = _acao(nota_id, lambda: servico.emitir(get_db(), tenant.cfg(), nota_id))
    if r:
        if r["status"] == "autorizada" and r.get("contingencia"):
            flash(f"NF-e autorizada em CONTINGÊNCIA ({r['contingencia']})! Protocolo {r['protocolo']}. "
                  "A SEFAZ da sua UF estava indisponível; a nota tem o mesmo valor fiscal.", "aviso")
        elif r["status"] == "autorizada":
            flash(f"NF-e autorizada! Protocolo {r['protocolo']}.", "ok")
        else:
            flash(f"{r['status'].capitalize()}: {r['cstat']} - {r['xmotivo']}", "erro")
    return redirect(url_for("main.nota", nota_id=nota_id))


@bp.post("/notas/<int:nota_id>/consultar")
@login_required
def nota_consultar(nota_id):
    r = _acao(nota_id, lambda: servico.consultar(get_db(), tenant.cfg(), nota_id))
    if r:
        flash(f"SEFAZ: {r['cstat']} - {r['xmotivo']}", "ok" if r["status"] == "autorizada" else "aviso")
    return redirect(url_for("main.nota", nota_id=nota_id))


@bp.post("/notas/<int:nota_id>/cancelar")
@login_required
def nota_cancelar(nota_id):
    r = _acao(nota_id, lambda: servico.cancelar(get_db(), tenant.cfg(), nota_id,
                                                _f("justificativa")))
    if r:
        if r["cancelada"]:
            flash(f"NF-e cancelada. Protocolo do evento {r['protocolo']}.", "ok")
        else:
            flash(f"Cancelamento não aceito: {r['cstat']} - {r['xmotivo']}", "erro")
    return redirect(url_for("main.nota", nota_id=nota_id))


@bp.post("/notas/<int:nota_id>/excluir")
@login_required
def nota_excluir(nota_id):
    db = get_db()
    n = db.execute("SELECT status, chave FROM notas WHERE id = ?", (nota_id,)).fetchone()
    if n is None:
        abort(404)
    if n["status"] != "rascunho":
        flash("Só é possível excluir rascunhos (notas já enviadas fazem parte da escrituração).", "erro")
        return redirect(url_for("main.nota", nota_id=nota_id))
    db.execute("DELETE FROM notas WHERE id = ?", (nota_id,))
    db.commit()
    flash("Rascunho excluído.", "ok")
    return redirect(url_for("main.notas"))


def _nota_xml(nota_id):
    n = get_db().execute("SELECT * FROM notas WHERE id = ?", (nota_id,)).fetchone()
    if n is None:
        abort(404)
    return n


@bp.get("/notas/<int:nota_id>/xml")
@login_required
def nota_xml(nota_id):
    n = _nota_xml(nota_id)
    xml = n["xml_proc"] or n["xml_assinado"]
    if not xml:
        abort(404, "Esta nota ainda não possui XML.")
    sufixo = "procNFe" if n["xml_proc"] else "nfe-nao-autorizada"
    return Response(xml, mimetype="application/xml",
                    headers={"Content-Disposition": f'attachment; filename="{n["chave"]}-{sufixo}.xml"'})


@bp.get("/notas/<int:nota_id>/xml-cancelamento")
@login_required
def nota_xml_cancelamento(nota_id):
    n = _nota_xml(nota_id)
    if not n["cancel_xml"]:
        abort(404, "Esta nota não possui evento de cancelamento.")
    return Response(n["cancel_xml"], mimetype="application/xml",
                    headers={"Content-Disposition": f'attachment; filename="{n["chave"]}-cancelamento.xml"'})


@bp.get("/notas/<int:nota_id>/danfe.pdf")
@login_required
def nota_danfe(nota_id):
    n = _nota_xml(nota_id)
    xml = n["xml_proc"] or n["xml_assinado"]
    if not xml:
        abort(404, "Emita a nota para gerar o DANFE.")
    pdf = gerar_danfe(xml, cancelada=n["status"] == "cancelada", logo=logo.ler())
    return Response(pdf, mimetype="application/pdf",
                    headers={"Content-Disposition": f'inline; filename="danfe-{n["numero"]}.pdf"'})


@bp.get("/notas/exportar")
@login_required
def notas_exportar():
    """ZIP com os XMLs autorizados (e cancelamentos) de um mês - é o que o contador pede."""
    mes = request.args.get("mes", "")
    ambiente = request.args.get("ambiente", "1")
    if not re.fullmatch(r"\d{4}-\d{2}", mes) or ambiente not in ("1", "2"):
        abort(400, "Informe o mês no formato AAAA-MM.")
    linhas = get_db().execute(
        "SELECT * FROM notas WHERE ambiente = ? AND status IN ('autorizada', 'cancelada') "
        "AND substr(dh_emissao, 1, 7) = ? ORDER BY numero", (ambiente, mes)).fetchall()
    if not linhas:
        flash("Nenhuma nota autorizada nesse mês/ambiente.", "aviso")
        return redirect(url_for("main.notas"))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for n in linhas:
            if n["xml_proc"]:
                z.writestr(f"{n['chave']}-procNFe.xml", n["xml_proc"])
            if n["cancel_xml"]:
                z.writestr(f"{n['chave']}-cancelamento.xml", n["cancel_xml"])
    return Response(buf.getvalue(), mimetype="application/zip",
                    headers={"Content-Disposition": f'attachment; filename="xmls-{mes}.zip"'})


@bp.get("/backup")
@login_required
def backup():
    db = get_db()
    return render_template("backup.html", r=backup_notas.resumo(db), esp=tenant.uso_espaco(forcar=True))


@bp.get("/backup/baixar")
@login_required
def backup_baixar():
    """ZIP com os XMLs (todos, ou de um mês) + planilha de conferência. Nunca é bloqueado por plano vencido/espaço cheio."""
    ambiente = request.args.get("ambiente", "1")
    if ambiente not in ("1", "2", "todos"):
        abort(400, "Ambiente inválido.")
    try:
        arq, qtd = backup_notas.gerar_zip(get_db(), request.args.get("mes"), None if ambiente == "todos" else ambiente)
    except ValueError as exc:
        abort(400, str(exc))
    if qtd == 0:
        flash("Nenhuma nota autorizada nesse período/ambiente.", "aviso")
        return redirect(url_for("main.backup"))
    mes = request.args.get("mes") or "completo"
    return send_file(arq, mimetype="application/zip", as_attachment=True,
                     download_name=f"backup-notas-{mes}.zip")


@bp.post("/backup/reparar")
@login_required
def backup_reparar():
    n = backup_notas.reparar_arquivos(get_db(), tenant.cfg())
    flash(f"{n} arquivo(s) XML recriado(s) no disco a partir do banco." if n else "Todos os arquivos XML estão no disco.", "ok")
    return redirect(url_for("main.backup"))


# ----------------------------------------------------------------------------------------
# Integrações com lojas virtuais
# ----------------------------------------------------------------------------------------
def _plataforma(nome):
    if nome not in PLATAFORMAS:
        abort(404)
    return PLATAFORMAS[nome]


def _redirect_ml():
    return url_for("main.integracao_ml_retorno", _external=True)


@bp.get("/integracoes")
@login_required
def integracoes():
    db = get_db()
    cartoes = []
    for chave, mod in PLATAFORMAS.items():
        cfg = importador.carregar_config(db, chave)
        row = db.execute("SELECT ultima_importacao FROM integracoes WHERE plataforma = ?", (chave,)).fetchone()
        cartoes.append({"chave": chave, "nome": mod.NOME, "campos": mod.CAMPOS, "cfg": cfg,
                        "configurada": bool(cfg), "ultima": row["ultima_importacao"] if row else None,
                        "autorizada": bool(cfg.get("refresh_token") or cfg.get("access_token"))})
    recentes = db.execute(
        "SELECT p.*, n.status nota_status FROM pedidos_importados p LEFT JOIN notas n ON n.id = p.nota_id "
        "ORDER BY p.id DESC LIMIT 20").fetchall()
    return render_template("integracoes.html", cartoes=cartoes, recentes=recentes,
                           redirect_ml=_redirect_ml(), ncm_padrao=catalogo.ncm_padrao(db),
                           shopify_versao=PLATAFORMAS["shopify"].VERSAO_PADRAO)


@bp.post("/integracoes/<plataforma>")
@login_required
def integracao_salvar(plataforma):
    mod = _plataforma(plataforma)
    db = get_db()
    cfg = importador.carregar_config(db, plataforma)
    for nome, _rotulo, secreto in mod.CAMPOS:
        valor = request.form.get(nome, "").strip()
        if secreto and not valor:
            continue                       # campo secreto em branco = manter o atual
        cfg[nome] = valor
    if plataforma == "shopify":
        cfg["versao"] = request.form.get("versao", "").strip()
    if plataforma == "nuvemshop":
        cfg.pop("via_app", None)           # credenciais digitadas pelo cliente passam a valer e o app não as sobrescreve
    importador.salvar_config(db, plataforma, cfg)
    flash(f"Credenciais da {mod.NOME} salvas.", "ok")
    return redirect(url_for("main.integracoes") + f"#{plataforma}")


@bp.post("/integracoes/<plataforma>/testar")
@login_required
def integracao_testar(plataforma):
    mod = _plataforma(plataforma)
    db = get_db()
    cfg = importador.carregar_config(db, plataforma)
    try:
        msg = mod.testar(cfg)
        importador.salvar_config(db, plataforma, cfg)
        flash(msg, "ok")
    except ErroIntegracao as exc:
        flash(str(exc), "erro")
    return redirect(url_for("main.integracoes") + f"#{plataforma}")


@bp.post("/integracoes/<plataforma>/importar")
@login_required
def integracao_importar(plataforma):
    mod = _plataforma(plataforma)
    db = get_db()
    dias = int(request.form["dias"]) if request.form.get("dias", "").isdigit() else 30
    dias = min(max(dias, 1), 120)
    try:
        ncm_pad = so_digitos(_f("ncm_padrao"))
        if ncm_pad and len(ncm_pad) != 8:
            flash("O NCM padrão deve ter 8 dígitos; foi ignorado nesta importação.", "erro")
            ncm_pad = ""
        r = importador.importar(db, plataforma, servico.carregar_empresa(db), _salvar_nota, dias,
                                ncm_padrao=ncm_pad)
    except ErroIntegracao as exc:
        flash(str(exc), "erro")
        return redirect(url_for("main.integracoes") + f"#{plataforma}")
    flash(f"{mod.NOME}: {r['novos']} pedido(s) importado(s) como rascunho, "
          f"{r['duplicados']} já importado(s) antes, {len(r['ignorados'])} não importado(s).", "ok")
    for msg in r["ignorados"][:10]:
        flash(msg + " (corrija na loja ou cadastre o documento e importe de novo)", "erro")
    for msg in r["avisos"][:10]:
        flash(msg, "erro")
    return redirect(url_for("main.integracoes") + f"#{plataforma}")


@bp.post("/integracoes/mercadolivre/autorizar")
@login_required
def integracao_ml_autorizar():
    cfg = importador.carregar_config(get_db(), "mercadolivre")
    if not cfg.get("client_id") or not cfg.get("client_secret"):
        flash("Salve o App ID e o Secret antes de autorizar.", "erro")
        return redirect(url_for("main.integracoes") + "#mercadolivre")
    import secrets as _s
    session["ml_state"] = _s.token_urlsafe(24)
    return redirect(ml.url_autorizacao(cfg, _redirect_ml(), session["ml_state"]))


@bp.get("/integracoes/mercadolivre/retorno")
@login_required
def integracao_ml_retorno():
    db = get_db()
    esperado = session.pop("ml_state", None)
    if not esperado or request.args.get("state") != esperado or not request.args.get("code"):
        flash("Autorização do Mercado Livre cancelada ou inválida.", "erro")
        return redirect(url_for("main.integracoes") + "#mercadolivre")
    cfg = importador.carregar_config(db, "mercadolivre")
    try:
        ml.trocar_codigo(cfg, request.args["code"], _redirect_ml())
        importador.salvar_config(db, "mercadolivre", cfg)
        flash("Mercado Livre autorizado.", "ok")
    except ErroIntegracao as exc:
        flash(str(exc), "erro")
    return redirect(url_for("main.integracoes") + "#mercadolivre")
