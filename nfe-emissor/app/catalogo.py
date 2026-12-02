"""Catálogo de produtos: reconhecer o que já existe (para não duplicar), NCM padrão, edição em lote e unificação.

Por que existe: as lojas e as planilhas mandam um "código" diferente a cada importação (número da linha do
pedido, ID interno...). Antes, qualquer código novo virava um produto novo. Agora, se o código não existe,
procuramos o mesmo produto pelo EAN/GTIN e pela descrição, mantemos o código JÁ CADASTRADO e guardamos o
código recebido como apelido, para reconhecê-lo direto na próxima vez.
"""
import re

from .nfe.util import sem_acento, so_digitos

COLUNAS_FISCAIS = ("ncm", "cest", "unidade", "origem", "cfop", "cst_icms", "aliq_icms",
                   "cst_pis", "aliq_pis", "cst_cofins", "aliq_cofins")


def norm_codigo(codigo) -> str:
    return re.sub(r"\s+", " ", str(codigo or "")).strip().lower()


def norm_descricao(texto) -> str:
    """'Camiseta  AZUL – (M)' e 'camiseta azul m' viram a mesma chave."""
    return re.sub(r"[^a-z0-9]+", " ", sem_acento(str(texto or "")).lower()).strip()


def ean_valido(ean) -> str:
    e = so_digitos(ean or "")
    return e if len(e) in (8, 12, 13, 14) and set(e) != {"0"} else ""


# ---------------------------------------------------------------- ajustes (NCM padrão etc.)
def ler_ajuste(db, chave, padrao="") -> str:
    r = db.execute("SELECT valor FROM ajustes WHERE chave = ?", (chave,)).fetchone()
    return r["valor"] if r else padrao


def gravar_ajuste(db, chave, valor):
    db.execute("INSERT INTO ajustes (chave, valor) VALUES (?, ?) "
               "ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor", (chave, str(valor)))


def ncm_padrao(db) -> str:
    n = so_digitos(ler_ajuste(db, "ncm_padrao"))
    return n if len(n) == 8 else ""


def reconhecer_por_descricao(db) -> bool:
    return ler_ajuste(db, "reconhecer_descricao", "1") != "0"


# ---------------------------------------------------------------- reconhecimento
class Catalogo:
    """Índice em memória dos produtos (uma importação inteira usa o mesmo, sem consultar o banco por linha)."""

    def __init__(self, db, por_descricao=True):
        self.db = db
        self.por_descricao = por_descricao
        self.codigo, self.alias, self.ean, self.desc = {}, {}, {}, {}
        for r in db.execute("SELECT id, codigo, descricao, ean FROM produtos ORDER BY id"):
            self._indexar(r["id"], r["codigo"], r["descricao"], r["ean"])
        for r in db.execute("SELECT codigo_externo, produto_id FROM produto_aliases"):
            self.alias.setdefault(norm_codigo(r["codigo_externo"]), r["produto_id"])

    def _indexar(self, pid, codigo, descricao, ean):
        self.codigo.setdefault(norm_codigo(codigo), pid)
        if ean_valido(ean):
            self.ean.setdefault(ean_valido(ean), pid)
        d = norm_descricao(descricao)
        if d:
            self.desc.setdefault(d, pid)

    def registrar(self, pid, codigo, descricao, ean=""):
        self._indexar(pid, codigo, descricao, ean)

    def achar(self, codigo="", descricao="", ean=""):
        """-> (produto_id | None, como). 'como': codigo | apelido | ean | descricao."""
        c = norm_codigo(codigo)
        if c and c in self.codigo:
            return self.codigo[c], "codigo"
        if c and c in self.alias:
            return self.alias[c], "apelido"
        e = ean_valido(ean)
        if e and e in self.ean:
            return self.ean[e], "ean"
        d = norm_descricao(descricao)
        if self.por_descricao and d and d in self.desc:
            return self.desc[d], "descricao"
        return None, ""

    def guardar_apelido(self, pid, codigo_externo):
        """Lembra que este código de fora é o produto `pid` (não faz nada se já for o código dele)."""
        c = norm_codigo(codigo_externo)
        if not c or self.codigo.get(c) == pid or self.alias.get(c) == pid:
            return
        if c in self.codigo or c in self.alias:        # já pertence a outro produto: não rouba
            return
        self.db.execute("INSERT OR IGNORE INTO produto_aliases (codigo_externo, produto_id) VALUES (?, ?)",
                        (str(codigo_externo).strip()[:60], pid))
        self.alias[c] = pid


# ---------------------------------------------------------------- pendências
def reavaliar(db, pid, crt):
    """Recalcula 'incompleto' de um produto depois de mudar NCM e demais campos."""
    from . import importacao
    r = db.execute("SELECT * FROM produtos WHERE id = ?", (pid,)).fetchone()
    if r is None:
        return
    base = importacao.padrao_produto(crt)
    _d, erros = importacao.validar_produto({k: ("" if r[k] is None else str(r[k])) for k in base}, crt)
    db.execute("UPDATE produtos SET pendente = ?, pendencias = ? WHERE id = ?",
               (1 if erros else 0, " | ".join(erros)[:900], pid))


# ---------------------------------------------------------------- edição em lote
def validar_lote(valores: dict, crt: str):
    """Valida só os campos preenchidos. Devolve (campos_limpos, erros)."""
    from . import importacao
    from .nfe import tabelas as T
    erros, limpos = [], {}
    for campo, bruto in valores.items():
        bruto = (bruto or "").strip()
        if not bruto:
            continue
        if campo == "ncm":
            v = so_digitos(bruto)
            if len(v) != 8:
                erros.append("NCM deve ter 8 dígitos.")
            limpos[campo] = v
        elif campo == "cest":
            v = so_digitos(bruto)
            if len(v) != 7:
                erros.append("CEST deve ter 7 dígitos.")
            limpos[campo] = v
        elif campo == "cfop":
            v = so_digitos(bruto)
            if len(v) != 4:
                erros.append("CFOP deve ter 4 dígitos.")
            limpos[campo] = v
        elif campo == "origem":
            if bruto not in tuple("012345678"):
                erros.append("Origem deve ser um número de 0 a 8.")
            limpos[campo] = bruto
        elif campo == "cst_icms":
            validos = [c for c, _ in (T.ICMS_SIMPLES if crt in ("1", "2") else T.ICMS_NORMAL)]
            if bruto not in validos:
                erros.append(f"CST/CSOSN do ICMS deve ser um de: {', '.join(validos)}.")
            limpos[campo] = bruto
        elif campo in ("cst_pis", "cst_cofins"):
            if not re.fullmatch(r"\d{2}", bruto):
                erros.append(f"{campo.upper().replace('_', ' ')} deve ter 2 dígitos.")
            limpos[campo] = bruto
        elif campo in ("aliq_icms", "aliq_pis", "aliq_cofins"):
            msgs = []
            v = importacao._decimal(bruto, campo, msgs, "0")
            if msgs:
                erros.append(f"{campo}: valor inválido ({bruto}).")
            else:
                limpos[campo] = v
        elif campo == "unidade":
            limpos[campo] = re.sub(r"[^A-Z0-9]", "", bruto.upper())[:6] or "UN"
    return limpos, erros


def aplicar_lote(db, ids, campos: dict, crt: str, so_vazios=False) -> int:
    """Aplica `campos` aos produtos `ids`. so_vazios: não sobrescreve campo que já tem valor."""
    n = 0
    for i in range(0, len(ids), 500):
        lote = ids[i:i + 500]
        marcas = ",".join("?" * len(lote))
        for r in db.execute(f"SELECT * FROM produtos WHERE id IN ({marcas})", lote).fetchall():
            novos = {c: v for c, v in campos.items()
                     if not (so_vazios and str(r[c] or "").strip())}
            if not novos:
                continue
            db.execute(f"UPDATE produtos SET {', '.join(c + '=?' for c in novos)} WHERE id = ?",
                       [*novos.values(), r["id"]])
            reavaliar(db, r["id"], crt)
            n += 1
    return n


# ---------------------------------------------------------------- unificar duplicados já existentes
def _nota_produto(r):
    """Quanto mais completo, melhor para ser o produto que fica."""
    return (0 if r["pendente"] else 1, 1 if (r["ncm"] or "").strip() else 0, 1 if r["ativo"] else 0, -r["id"])


def grupos_duplicados(db):
    """Produtos com a mesma descrição (ou o mesmo EAN). Devolve lista de listas de linhas (a 1ª é a que fica)."""
    linhas = db.execute("SELECT * FROM produtos ORDER BY id").fetchall()
    pai = {r["id"]: r["id"] for r in linhas}

    def raiz(x):
        while pai[x] != x:
            pai[x] = pai[pai[x]]
            x = pai[x]
        return x

    def unir(a, b):
        ra, rb = raiz(a), raiz(b)
        if ra != rb:
            pai[max(ra, rb)] = min(ra, rb)

    por_desc, por_ean = {}, {}
    for r in linhas:
        d = norm_descricao(r["descricao"])
        if d:
            unir(por_desc.setdefault(d, r["id"]), r["id"])
        e = ean_valido(r["ean"])
        if e:
            unir(por_ean.setdefault(e, r["id"]), r["id"])
    grupos = {}
    for r in linhas:
        grupos.setdefault(raiz(r["id"]), []).append(r)
    saida = [sorted(g, key=_nota_produto, reverse=True) for g in grupos.values() if len(g) > 1]
    return sorted(saida, key=lambda g: (-len(g), norm_descricao(g[0]["descricao"])))


def unificar(db, ids_grupo, crt) -> int:
    """Junta o grupo no produto mais completo. Notas já feitas passam a apontar para ele; os códigos dos
    duplicados viram apelidos. Devolve quantos produtos foram removidos."""
    marcas = ",".join("?" * len(ids_grupo))
    linhas = db.execute(f"SELECT * FROM produtos WHERE id IN ({marcas})", list(ids_grupo)).fetchall()
    if len(linhas) < 2:
        return 0
    linhas = sorted(linhas, key=_nota_produto, reverse=True)
    fica, outros = linhas[0], linhas[1:]
    faltando = {c: next((o[c] for o in outros if str(o[c] or "").strip()), None)
                for c in ("ncm", "cest", "ean") if not str(fica[c] or "").strip()}
    faltando = {c: v for c, v in faltando.items() if v}
    if faltando:
        db.execute(f"UPDATE produtos SET {', '.join(c + '=?' for c in faltando)} WHERE id = ?",
                   [*faltando.values(), fica["id"]])
    for o in outros:
        db.execute("UPDATE nota_itens SET produto_id = ? WHERE produto_id = ?", (fica["id"], o["id"]))
        db.execute("UPDATE produto_aliases SET produto_id = ? WHERE produto_id = ?", (fica["id"], o["id"]))
        db.execute("INSERT OR IGNORE INTO produto_aliases (codigo_externo, produto_id) VALUES (?, ?)",
                   (o["codigo"], fica["id"]))
        db.execute("DELETE FROM produtos WHERE id = ?", (o["id"],))
    reavaliar(db, fica["id"], crt)
    return len(outros)
