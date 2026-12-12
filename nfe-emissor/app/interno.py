"""Chamadas internas do Turbo Prospect para o emissor (app TurboNotas na Nuvemshop).

Não são páginas: só o servidor do Turbo Prospect chama, sempre com os cabeçalhos assinados (tenant.autenticar).
Por isso ficam fora da proteção CSRF (que existe para formulários de navegador) e exigem papel owner/admin.
"""
from flask import Blueprint, g, jsonify, request

from . import servico
from .db import get_db
from .integracoes import ErroIntegracao, importador

bp = Blueprint("interno", __name__, url_prefix="/interno")


@bp.before_request
def _so_gestor():
    if g.get("papel") not in ("owner", "admin"):
        return jsonify(erro="acesso negado"), 403
    return None


@bp.post("/nuvemshop")
def nuvemshop_salvar():
    d = request.get_json(silent=True) or {}
    store_id = str(d.get("store_id", "")).strip()
    token = str(d.get("access_token", "")).strip()
    if not store_id.isdigit() or not token:
        return jsonify(erro="store_id e access_token são obrigatórios"), 400
    db = get_db()
    atual = importador.carregar_config(db, "nuvemshop")
    if atual and not atual.get("via_app"):
        # O cliente já configurou a Nuvemshop manualmente em Integrações: não troca as credenciais dele.
        return jsonify(ok=True, ignorado="configuracao_manual")
    importador.salvar_config(db, "nuvemshop", {"store_id": store_id, "access_token": token, "via_app": True})
    return jsonify(ok=True)


@bp.delete("/nuvemshop")
def nuvemshop_remover():
    db = get_db()
    if importador.carregar_config(db, "nuvemshop").get("via_app"):     # nunca apaga a configuração manual do cliente
        db.execute("DELETE FROM integracoes WHERE plataforma = 'nuvemshop'")
        db.commit()
    return jsonify(ok=True)


@bp.post("/nuvemshop/importar")
def nuvemshop_importar():
    from .views import _salvar_nota
    d = request.get_json(silent=True) or {}
    dias = d.get("dias")
    dias = min(max(int(dias), 1), 30) if isinstance(dias, int) or str(dias).isdigit() else 2
    db = get_db()
    try:
        r = importador.importar(db, "nuvemshop", servico.carregar_empresa(db), _salvar_nota, dias)
    except ErroIntegracao as exc:
        return jsonify(erro=str(exc)), 422
    return jsonify(novos=r["novos"], duplicados=r["duplicados"], ignorados=len(r["ignorados"]))
