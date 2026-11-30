// backend/src/services/whatsapp/nativeWhatsappService.js
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const prisma = require('../../config/db');
const env = require('../../config/env');
const chatMediaService = require('./chatMediaService');
const audioConvertService = require('./audioConvertService');
const chromiumGuard = require('./chromiumGuard');

// Driver de conexão: 'wwebjs' (padrão, abre um Chromium por número) ou 'baileys' (sem navegador, bem mais leve).
// Escolhido por WHATSAPP_DRIVER no .env. A biblioteca do driver NÃO escolhido nem chega a ser carregada.
const USE_BAILEYS = env.whatsappDriver === 'baileys';
let wwebjsLib = null;
function wwebjs() {
  if (!wwebjsLib) {
    require('./patchWwebjs'); // precisa vir ANTES do whatsapp-web.js (corrige envio de mídia)
    wwebjsLib = require('whatsapp-web.js');
  }
  return wwebjsLib;
}

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4',
  '.opus': 'audio/ogg', '.wav': 'audio/wav', '.pdf': 'application/pdf', '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.txt': 'text/plain', '.csv': 'text/csv', '.zip': 'application/zip'
};

/** Anexo no formato do driver ativo (o do Baileys é só um objeto com mimetype/data/filename). */
function buildMedia(filePath, mime, name) {
  const fileName = name || path.basename(filePath);
  if (!USE_BAILEYS) {
    const { MessageMedia } = wwebjs();
    return mime
      ? new MessageMedia(mime, fs.readFileSync(filePath).toString('base64'), fileName)
      : MessageMedia.fromFilePath(filePath);
  }
  return {
    mimetype: mime || MIME_BY_EXT[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
    data: fs.readFileSync(filePath).toString('base64'),
    filename: fileName
  };
}

// Marca (em mediaMime) uma mensagem cujo anexo não baixou; mediaName guarda o id da mensagem no WhatsApp.
const PENDING_MEDIA_MIME = 'pending/whatsapp';

// Quando o WhatsApp está publicando uma versão nova do Web, a página recarrega
// sozinha e a inicialização falha por alguns minutos. Mais tentativas, com
// espera crescente, deixam o sistema se recuperar sem intervenção.
const MAX_AUTO_RETRIES = 8;
const RETRY_DELAYS_MS = [5000, 15000, 30000, 60000, 120000, 180000, 300000, 300000];

// O QR pode ser renovado várias vezes. O watchdog só dispara quando não há
// nenhum sinal de progresso dentro da janela.
const INIT_TIMEOUT_MS = 120000;
const QR_SCAN_WINDOW_MS = 90000;
const READY_AFTER_AUTH_MS = 120000;

// Teto absoluto apenas enquanto a sessão ainda NÃO foi autenticada.
// Depois de authenticated o teto é cancelado: a janela de ready passa a ser
// controlada exclusivamente por READY_AFTER_AUTH_MS.
const HARD_CEILING_MS = 10 * 60 * 1000;

// Monitor de saúde: detecta sessões "mortas" (Chromium travado, PC que
// dormiu, página crashada) que NÃO disparam o evento 'disconnected'.
const HEALTH_INTERVAL_MS = 60 * 1000;
const HEALTH_CHECK_TIMEOUT_MS = 20 * 1000;
const HEALTH_MAX_MISSES = 3;

// Tempo máximo para consultar/resolver um número (getNumberId) antes de enviar.
const RESOLVE_TIMEOUT_MS = 30 * 1000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label = 'timeout') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const NO_LID_REGEX = /no lid for user/i;
const DEAD_PAGE_REGEX = /session closed|target closed|protocol error|execution context|browser has disconnected|page crashed/i;
// Inclui erros de rede/tempo esgotado do Baileys: com a rede oscilando eles NÃO são culpa do contato e o disparo deve esperar e tentar de novo (não marcar falha).
const CONNECTION_ERROR_REGEX = /session closed|target closed|protocol error|disconnected|execution context|not connected|navigation|page crashed|connection closed|connection failure|connection terminated|stream errored|timed out|tempo esgotado|econnreset|etimedout|enotfound|eai_again|socket hang up/i;

class NativeWhatsappService {
  constructor() {
    this.clients = new Map();
    this.initializing = new Set();
    this.retryCounts = new Map();
    this.retryTimers = new Map();
    this.watchdogTimers = new Map();
    this.hardCeilingTimers = new Map();
    this.authenticatedFlags = new Map();
    this.readyFlags = new Map();

    // Impede que logout/destroy/initialize concorram na mesma sessão.
    this.destroying = new Set();

    // Cada initialize() recebe uma geração. Eventos atrasados de uma sessão
    // antiga nunca podem destruir ou alterar o estado de uma sessão nova.
    this.generations = new Map();

    // Novos controles (estabilidade)
    this.qrFlags = new Map();       // true = o WhatsApp pediu QR (sessão em disco inválida)
    this.owners = new Map();        // connectionId -> userId
    this.healthMisses = new Map();  // falhas consecutivas do monitor de saúde
    this.healthTimer = null;
    this.healthRunning = false;
    this.shuttingDown = false;
    this.deleted = new Set();       // conexões apagadas de propósito: nenhuma abertura em andamento pode ressuscitá-las
  }

  isReady(connectionId) {
    return !!this.clients.get(connectionId) && !!this.readyFlags.get(connectionId) && !this.destroying.has(connectionId);
  }

  sessionDirOf(connectionId) {
    return path.join(this.getSessionsRoot(), `session-${connectionId}`);
  }

  /**
   * Mata processos Chromium "órfãos" que ainda seguram o perfil desta sessão
   * (acontece quando o Node é fechado à força no Windows). Sem isso, a
   * próxima inicialização trava/corrompe a sessão e o QR é pedido de novo.
   */
  killOrphanBrowsers(connectionId) {
    return new Promise((resolve) => {
      const marker = `session-${connectionId}`; // só ASCII (UUID): seguro p/ filtro
      const done = () => resolve();
      try {
        if (process.platform === 'win32') {
          const script =
            "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'chrome*' -and $_.CommandLine -like '*" +
            marker +
            "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
          execFile(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-Command', script],
            { timeout: 15000, windowsHide: true },
            done
          );
        } else {
          execFile('pkill', ['-f', marker], { timeout: 10000 }, done);
        }
      } catch {
        done();
      }
    });
  }

  /** Remove travas de perfil deixadas por um Chromium que morreu sem fechar. */
  clearStaleLocks(connectionId) {
    const dir = this.sessionDirOf(connectionId);
    for (const name of ['lockfile', 'SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
      } catch {
        // ignora: ainda em uso ou inexistente
      }
    }
  }

  getSessionsRoot() {
    return path.join(__dirname, '../../../sessions');
  }

  nextGeneration(connectionId) {
    const generation = (this.generations.get(connectionId) || 0) + 1;
    this.generations.set(connectionId, generation);
    return generation;
  }

  isCurrent(connectionId, client, generation) {
    return this.generations.get(connectionId) === generation && this.clients.get(connectionId) === client;
  }

  async clearSessionFiles(connectionId, { attempts = 15, waitMs = 1000 } = {}) {
    const sessionDir = path.join(this.getSessionsRoot(), `session-${connectionId}`);

    if (!fs.existsSync(sessionDir)) return true;

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        console.log(`🧹 Sessão em disco removida: ${sessionDir}`);
        return true;
      } catch (err) {
        const message = String(err?.message || err);
        const busy = err?.code === 'EBUSY' || err?.code === 'EPERM' || /resource busy|locked/i.test(message);

        if (!busy || attempt === attempts) {
          console.error(`❌ Não foi possível limpar a sessão ${connectionId}:`, message);
          return false;
        }

        console.warn(`⏳ Sessão ${connectionId} ainda está bloqueada. Tentativa ${attempt}/${attempts}...`);
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }

    return false;
  }

  async shutdownClient(connectionId, client, { clearFiles = false, keepRetryCount = false } = {}) {
    if (!client && !this.clients.has(connectionId)) {
      if (clearFiles) return this.clearSessionFiles(connectionId);
      return true;
    }

    if (this.destroying.has(connectionId)) {
      // Outro caminho já está encerrando esta sessão. Não inicie um segundo destroy().
      for (let i = 0; i < 20 && this.destroying.has(connectionId); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (clearFiles) return this.clearSessionFiles(connectionId);
      return !this.destroying.has(connectionId);
    }

    this.destroying.add(connectionId);

    // Invalida imediatamente eventos atrasados do Client antigo.
    this.nextGeneration(connectionId);
    this.clearTimers(connectionId);
    // Antes este contador era sempre zerado aqui, o que anulava o backoff e o
    // limite de tentativas. Agora só zera quando o encerramento é intencional.
    if (!keepRetryCount) this.retryCounts.delete(connectionId);
    this.initializing.delete(connectionId);
    this.authenticatedFlags.delete(connectionId);
    this.readyFlags.delete(connectionId);
    this.qrFlags.delete(connectionId);
    this.healthMisses.delete(connectionId);

    const currentClient = this.clients.get(connectionId);
    if (currentClient === client || !client) {
      this.clients.delete(connectionId);
    }

    try {
      if (client) {
        await Promise.race([
          client.destroy().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 30000))
        ]);
      }
    } finally {
      // Garante que nenhum Chromium fique vivo segurando o perfil.
      try {
        const proc = client?.pupBrowser?.process?.();
        if (proc && !proc.killed) proc.kill('SIGKILL');
      } catch {
        // já encerrado
      }
      await this.killOrphanBrowsers(connectionId);

      // O destroy() do whatsapp-web.js pode retornar antes de o Chromium
      // liberar completamente os arquivos do perfil no Windows.
      if (clearFiles) {
        await this.clearSessionFiles(connectionId);
      }
      this.destroying.delete(connectionId);
    }

    return !clearFiles || !fs.existsSync(path.join(this.getSessionsRoot(), `session-${connectionId}`));
  }

  /**
   * Fecha de vez o navegador de um Client que já não vale (sessão apagada, trocada ou reiniciada
   * enquanto ele ainda estava abrindo). Nunca mexe no navegador de uma sessão atual com o mesmo id.
   */
  async disposeStaleClient(connectionId, client) {
    try {
      await Promise.race([Promise.resolve(client.destroy()).catch(() => null), sleep(15000)]);
    } catch {
      // já fechado
    }
    try {
      const proc = client?.pupBrowser?.process?.();
      if (proc && !proc.killed) proc.kill('SIGKILL');
    } catch {
      // já encerrado
    }
    if (!this.isSessionInUse(connectionId)) await this.killOrphanBrowsers(connectionId);
    console.log(`🧹 [${connectionId}] Navegador de sessão antiga encerrado (evita ficar na memória).`);
  }

  isSessionInUse(connectionId) {
    return this.clients.has(connectionId) || this.initializing.has(connectionId) || this.destroying.has(connectionId);
  }

  /**
   * Mata todo Chromium de sessão que NENHUMA sessão ativa reconhece: sobras de sessão apagada, de
   * reinício forçado do servidor (o pm2 mata o Node em 1,6 s, antes de fechar os navegadores) etc.
   * Roda ao ligar o servidor e a cada 2 minutos.
   */
  async reapOrphanBrowsers() {
    const procs = await chromiumGuard.listChromium(this.getSessionsRoot());
    const orfas = new Set(procs.filter((p) => !this.isSessionInUse(p.sessionId)).map((p) => p.sessionId));
    for (const id of orfas) {
      await this.killOrphanBrowsers(id);
      console.warn(`🧹 Chromium órfão encerrado (sessão ${id} não está mais ativa) — memória liberada.`);
    }
    return { processes: procs.length, orphans: orfas.size };
  }

  /** Quantas sessões estão abertas e quanta memória cada uma usa (aproximado). Vai para o log a cada 5 min. */
  async logCapacity() {
    const procs = await chromiumGuard.listChromium(this.getSessionsRoot());
    const porSessao = new Map();
    for (const p of procs) porSessao.set(p.sessionId, (porSessao.get(p.sessionId) || 0) + p.rssMb);
    const total = Array.from(porSessao.values()).reduce((a, b) => a + b, 0);
    const livre = chromiumGuard.memoryAvailableMb();
    console.log(
      `📊 WhatsApp: ${this.clients.size} sessão(ões) no sistema, ${porSessao.size} navegador(es) rodando, ` +
        `~${porSessao.size ? Math.round(total / porSessao.size) : 0} MB por sessão (${Math.round(total)} MB no total), ` +
        `memória disponível no servidor: ${livre === null ? 'n/d' : livre + ' MB'}`
    );
  }

  /** Há memória para abrir mais um navegador de WhatsApp? Evita travar o servidor e falhar conexões. */
  checkCapacity() {
    const minimo = env.whatsappMinFreeMb;
    const livre = chromiumGuard.memoryAvailableMb();
    if (!minimo || livre === null || livre >= minimo) return { ok: true, availableMb: livre };
    return {
      ok: false,
      availableMb: livre,
      message:
        `O servidor está com pouca memória (${livre} MB livres; mínimo ${minimo} MB) para abrir mais um WhatsApp. ` +
        'Apague conexões que não usa mais ou aumente a memória do servidor, e tente de novo.'
    };
  }

  emitStatus(userId, connectionId, status, extra = {}) {
    const io = global.socketIoInstance;
    if (io) io.to(`user:${userId}`).emit('whatsapp:status', { connectionId, status, ...extra });
  }

  emitQr(userId, connectionId, qr) {
    const io = global.socketIoInstance;
    if (io) io.to(`user:${userId}`).emit('whatsapp:qr', { connectionId, qr });
  }

  async setStatus(connectionId, status) {
    await prisma.whatsappConnection
      .update({ where: { id: connectionId }, data: { status } })
      .catch(() => null);
  }

  clearWatchdog(connectionId) {
    const timer = this.watchdogTimers.get(connectionId);
    if (timer) clearTimeout(timer);
    this.watchdogTimers.delete(connectionId);
  }

  clearHardCeiling(connectionId) {
    const timer = this.hardCeilingTimers.get(connectionId);
    if (timer) clearTimeout(timer);
    this.hardCeilingTimers.delete(connectionId);
  }

  clearRetryTimer(connectionId) {
    const timer = this.retryTimers.get(connectionId);
    if (timer) clearTimeout(timer);
    this.retryTimers.delete(connectionId);
  }

  clearTimers(connectionId) {
    this.clearWatchdog(connectionId);
    this.clearHardCeiling(connectionId);
    this.clearRetryTimer(connectionId);
  }

  armWatchdog(connectionId, userId, ms, client, generation) {
    this.clearWatchdog(connectionId);
    const timer = setTimeout(() => {
      this.watchdogTimers.delete(connectionId);
      if (!this.isCurrent(connectionId, client, generation)) return;
      this.handleSessionFailure(
        connectionId,
        userId,
        `sem progresso por ${Math.round(ms / 1000)}s`,
        { client, generation }
      ).catch((err) => console.error(`Erro no watchdog ${connectionId}:`, err.message));
    }, ms);
    this.watchdogTimers.set(connectionId, timer);
  }

  async scheduleReconnect(connectionId, userId, { forceNew = false, reason = 'desconexão' } = {}) {
    if (
      this.shuttingDown ||
      this.retryTimers.has(connectionId) ||
      this.initializing.has(connectionId) ||
      this.clients.has(connectionId) ||
      this.destroying.has(connectionId)
    ) {
      return;
    }

    let attempts = this.retryCounts.get(connectionId) || 0;
    // Baileys com sessão salva: continua tentando a cada 5 min em vez de desistir (rede/banco oscilando não pode exigir novo QR).
    if (USE_BAILEYS && !forceNew && attempts >= MAX_AUTO_RETRIES) attempts = MAX_AUTO_RETRIES - 1;
    if (attempts >= MAX_AUTO_RETRIES) {
      this.retryCounts.delete(connectionId);
      await this.setStatus(connectionId, forceNew ? 'erro' : 'desconectado');
      this.emitStatus(userId, connectionId, forceNew ? 'erro' : 'desconectado', {
        reason,
        message: forceNew
          ? 'A sessão precisa de um novo QR. Clique em "Gerar novo QR".'
          : 'WhatsApp desconectado. Clique em "Gerar novo QR" se a reconexão automática não ocorrer.'
      });
      return;
    }

    const delay = RETRY_DELAYS_MS[attempts] || RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    this.retryCounts.set(connectionId, attempts + 1);
    await this.setStatus(connectionId, 'pendente');
    this.emitStatus(userId, connectionId, 'pendente', {
      reason,
      message: `Reconectando automaticamente em ${Math.ceil(delay / 1000)}s (tentativa ${attempts + 1}/${MAX_AUTO_RETRIES})...`
    });

    const timer = setTimeout(() => {
      this.retryTimers.delete(connectionId);
      this.initSession({ id: connectionId, userId, forceNew }).catch((err) =>
        console.error(`Erro na autorretentativa ${connectionId}:`, err.message)
      );
    }, delay);
    this.retryTimers.set(connectionId, timer);
  }

  async handleSessionFailure(connectionId, userId, reason, context = {}) {
    const { client: expectedClient = null, generation: expectedGeneration = null } = context;
    const currentClient = this.clients.get(connectionId);
    const currentGeneration = this.generations.get(connectionId);

    if (expectedClient && currentClient !== expectedClient) return;
    if (expectedGeneration && currentGeneration !== expectedGeneration) return;

    console.error(`❌ [${connectionId}] Falha de sessão WhatsApp (${reason})`);

    const client = currentClient;
    const wasAuthenticated = this.authenticatedFlags.get(connectionId) || false;
    const qrWasRequested = this.qrFlags.get(connectionId) || false;

    // Nunca apague o perfil aqui. Primeiro encerre o Chromium e aguarde os
    // arquivos serem liberados. Preserva o contador de tentativas (backoff).
    await this.shutdownClient(connectionId, client, { clearFiles: false, keepRetryCount: true });

    // CORREÇÃO IMPORTANTE: antes, qualquer falha ANTES do evento 'authenticated'
    // (por ex. Chromium lento demais para carregar) apagava a sessão salva e
    // obrigava a ler o QR de novo. Agora só exigimos novo QR quando o próprio
    // WhatsApp pediu QR (sessão realmente inválida) ou houve auth_failure.
    const forceNew = /auth_failure/i.test(String(reason)) || (qrWasRequested && !wasAuthenticated);
    await this.scheduleReconnect(connectionId, userId, { forceNew, reason });
  }

  /** Cria o cliente do WhatsApp conforme o driver escolhido (WHATSAPP_DRIVER). */
  createClient(connectionId) {
    if (USE_BAILEYS) {
      const { BaileysClient } = require('./baileysClient');
      return new BaileysClient({ clientId: connectionId, dataPath: this.getSessionsRoot() });
    }
    const { Client, LocalAuth } = wwebjs();
    const puppeteerOptions = {
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-accelerated-2d-canvas',
        '--no-first-run',
        '--disable-extensions',
        '--disable-default-apps',
        '--disable-background-networking',
        '--disable-sync',
        '--metrics-recording-only',
        '--mute-audio',
        '--disable-blink-features=AutomationControlled',
        // Evita que o Chromium "congele" a página do WhatsApp Web quando o
        // computador fica ocioso/minimizado (causa comum de quedas silenciosas).
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        ...(env.whatsappChromiumArgs || [])
      ]
    };

    const clientOptions = {
      authStrategy: new LocalAuth({
        clientId: connectionId,
        dataPath: this.getSessionsRoot()
      }),
      // Evita que a própria lib reinicie o mesmo client em paralelo ao nosso
      // mecanismo de reconexão.
      restartOnAuthFail: false,
      takeoverOnConflict: true,
      puppeteer: puppeteerOptions
    };

    // Versão do WhatsApp Web fixada (opcional): evita que a página recarregue
    // no meio da inicialização quando o WhatsApp publica uma versão nova.
    //  - Só WHATSAPP_WEB_VERSION definida  -> usa o arquivo salvo em .wwebjs_cache
    //  - + WHATSAPP_WEB_VERSION_CACHE_URL  -> baixa o HTML dessa versão da URL
    if (env.whatsappWebVersion) {
      clientOptions.webVersion = env.whatsappWebVersion;
      if (env.whatsappWebVersionCacheUrl) {
        clientOptions.webVersionCache = {
          type: 'remote',
          remotePath: env.whatsappWebVersionCacheUrl,
          strict: false
        };
      } else {
        clientOptions.webVersionCache = {
          type: 'local',
          path: path.join(__dirname, '../../../.wwebjs_cache/'),
          strict: false
        };
        const cacheFile = path.join(__dirname, '../../../.wwebjs_cache', `${env.whatsappWebVersion}.html`);
        if (!fs.existsSync(cacheFile)) {
          console.warn(
            `⚠️ WHATSAPP_WEB_VERSION=${env.whatsappWebVersion} não existe em .wwebjs_cache — será usada a versão mais recente.`
          );
        }
      }
      console.log(`📌 [${connectionId}] WhatsApp Web fixado em ${env.whatsappWebVersion}`);
    }

    return new Client(clientOptions);
  }

  /** A sessão tem credenciais salvas que este driver consegue reabrir sem pedir QR? */
  hasSavedSession(connectionId) {
    if (USE_BAILEYS) return fs.existsSync(path.join(this.sessionDirOf(connectionId), 'creds.json'));
    return fs.existsSync(this.sessionDirOf(connectionId));
  }

  async initSession({ id: connectionId, userId, forceNew = false }) {
    if (this.shuttingDown) return null;
    if (this.deleted.has(connectionId)) return null;

    if (this.destroying.has(connectionId)) {
      console.log(`⏳ Sessão ${connectionId} ainda está sendo encerrada. Nova inicialização aguardará.`);
      return null;
    }

    // Conta vencida/bloqueada: não abre navegador nenhum para ela.
    if (await require('../accessService').isAccountBlocked(userId)) {
      console.log(`⛔ Sessão ${connectionId} não iniciada: conta ${userId} sem acesso ativo.`);
      return null;
    }

    // Plano sem o módulo de Conexões de WhatsApp: não abre navegador.
    if (!(await require('../featureService').accountHasFeature(userId, 'conexoes'))) {
      console.log(`⛔ Sessão ${connectionId} não iniciada: o plano da conta ${userId} não inclui WhatsApp.`);
      return null;
    }

    if (this.clients.has(connectionId)) return this.clients.get(connectionId);
    if (this.initializing.has(connectionId)) {
      console.log(`⏳ Sessão ${connectionId} já está inicializando, aguarde...`);
      return null;
    }

    this.initializing.add(connectionId);
    this.owners.set(connectionId, userId);
    this.clearTimers(connectionId);
    this.authenticatedFlags.delete(connectionId);
    this.readyFlags.delete(connectionId);
    this.qrFlags.delete(connectionId);
    this.healthMisses.delete(connectionId);
    this.clearRetryTimer(connectionId);

    // Libera qualquer Chromium órfão que ainda segure o perfil desta sessão.
    await this.killOrphanBrowsers(connectionId);
    if (this.deleted.has(connectionId)) {   // apagada enquanto chegávamos aqui: não abre navegador nenhum
      this.initializing.delete(connectionId);
      return null;
    }

    if (forceNew) {
      const cleaned = await this.clearSessionFiles(connectionId);
      if (!cleaned) {
        this.initializing.delete(connectionId);
        await this.setStatus(connectionId, 'erro');
        this.emitStatus(userId, connectionId, 'erro', {
          message: 'Não foi possível liberar os arquivos da sessão anterior. O navegador ainda pode estar encerrando; tente gerar o QR novamente em alguns segundos.'
        });
        return null;
      }
    }

    if (this.deleted.has(connectionId)) {
      this.initializing.delete(connectionId);
      return null;
    }

    // Sessão preservada: remove travas deixadas por um encerramento brusco.
    if (!forceNew) this.clearStaleLocks(connectionId);

    const generation = this.nextGeneration(connectionId);

    const client = this.createClient(connectionId);
    this.clients.set(connectionId, client);

    client.on('qr', async (qr) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      console.log(`📱 QR RECEBIDO para conexão ${connectionId}`);
      this.qrFlags.set(connectionId, true);
      try {
        const qrDataUrl = await QRCode.toDataURL(qr, { width: 320 });
        if (!this.isCurrent(connectionId, client, generation)) return;
        await this.setStatus(connectionId, 'pendente');
        this.emitStatus(userId, connectionId, 'pendente');
        this.emitQr(userId, connectionId, qrDataUrl);
        this.armWatchdog(connectionId, userId, QR_SCAN_WINDOW_MS, client, generation);
        console.log(`📤 QR emitido via socket para user:${userId}`);
      } catch (error) {
        console.error(`Erro ao gerar QR Code da conexão ${connectionId}:`, error.message);
      }
    });

    client.on('loading_screen', (percent, message) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      console.log(`⏳ [${connectionId}] Carregando WhatsApp Web: ${percent}% — ${message}`);
      this.armWatchdog(connectionId, userId, INIT_TIMEOUT_MS, client, generation);
    });

    client.on('change_state', (state) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      console.log(`🔄 [${connectionId}] Estado: ${state}`);
      if (state === 'CONNECTED' && this.authenticatedFlags.get(connectionId)) {
        // Não substitui o ready; apenas registra atividade para não disparar
        // o watchdog durante uma navegação normal do WhatsApp Web.
        this.armWatchdog(connectionId, userId, READY_AFTER_AUTH_MS, client, generation);
      }
    });

    client.on('authenticated', () => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      if (this.authenticatedFlags.get(connectionId)) return;

      console.log(`🔐 [${connectionId}] Autenticado! Aguardando 'ready'...`);
      this.authenticatedFlags.set(connectionId, true);
      this.qrFlags.delete(connectionId);
      this.clearHardCeiling(connectionId);
      this.armWatchdog(connectionId, userId, READY_AFTER_AUTH_MS, client, generation);
      this.emitStatus(userId, connectionId, 'pendente', {
        message: 'Autenticado! Finalizando conexão...'
      });
    });

    client.on('ready', async () => {
      if (!this.isCurrent(connectionId, client, generation)) return;

      this.clearTimers(connectionId);
      this.retryCounts.delete(connectionId);
      this.authenticatedFlags.delete(connectionId);
      this.readyFlags.set(connectionId, true);
      this.qrFlags.delete(connectionId);
      this.healthMisses.delete(connectionId);

      // Se a página/navegador morrer sem avisar, recuperamos na hora em vez de
      // esperar o disparo falhar.
      try {
        const onGone = (why) => {
          if (!this.isCurrent(connectionId, client, generation)) return;
          if (this.destroying.has(connectionId) || this.shuttingDown) return;
          console.error(`❌ [${connectionId}] ${why}`);
          this.handleSessionFailure(connectionId, userId, why, { client, generation }).catch((err) =>
            console.error(`Erro recuperando sessão ${connectionId}:`, err.message)
          );
        };
        client.pupPage?.on('close', () => onGone('página do WhatsApp Web foi fechada'));
        client.pupPage?.on('error', () => onGone('página do WhatsApp Web travou (crash)'));
        client.pupBrowser?.on('disconnected', () => onGone('navegador (Chromium) encerrou'));
      } catch (err) {
        console.warn(`⚠️ [${connectionId}] Não foi possível monitorar a página:`, err.message);
      }

      const phone = client.info?.wid?.user || null;
      await prisma.whatsappConnection
        .update({ where: { id: connectionId }, data: { status: 'conectado', phone } })
        .catch(() => null);

      this.emitStatus(userId, connectionId, 'conectado', { phone });
      console.log(`✅ WhatsApp conectado: ${connectionId} (${phone})`);
    });

    client.on('auth_failure', async (message) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      console.error(`❌ Falha de autenticação WhatsApp ${connectionId}:`, message);
      this.authenticatedFlags.delete(connectionId);
      this.clearTimers(connectionId);
      await this.handleSessionFailure(connectionId, userId, `auth_failure: ${message}`, {
        client,
        generation
      });
    });

    client.on('disconnected', async (reason) => {
      if (!this.isCurrent(connectionId, client, generation)) return;

      console.log(`⚠️ WhatsApp desconectado: ${connectionId} (${reason})`);

      const normalized = String(reason || '').toUpperCase();
      const mustPairAgain = ['LOGOUT', 'UNPAIRED', 'UNPAIRED_IDLE', 'UNPAIRED_PHONE'].some((x) =>
        normalized.includes(x)
      );

      // IMPORTANTE: não remova a pasta enquanto o Chromium ainda está vivo.
      // O antigo código fazia clearSessionFiles() diretamente neste evento,
      // causando EBUSY no Windows e deixando o profile.lock ativo.
      await this.shutdownClient(connectionId, client, { clearFiles: mustPairAgain, keepRetryCount: !mustPairAgain });

      if (mustPairAgain) {
        this.retryCounts.delete(connectionId);

        const sessionDir = path.join(this.getSessionsRoot(), `session-${connectionId}`);
        const cleaned = !fs.existsSync(sessionDir);

        await this.setStatus(connectionId, cleaned ? 'erro' : 'pendente');
        this.emitStatus(userId, connectionId, cleaned ? 'erro' : 'pendente', {
          reason,
          message: cleaned
            ? 'O WhatsApp encerrou a sessão. Gere um novo QR para conectar novamente.'
            : 'O navegador ainda está liberando a sessão anterior. Aguarde alguns segundos e gere um novo QR.'
        });
        return;
      }

      await this.setStatus(connectionId, 'desconectado');
      this.emitStatus(userId, connectionId, 'desconectado', {
        reason,
        message: 'Conexão perdida. Tentando reconectar automaticamente...'
      });

      await this.scheduleReconnect(connectionId, userId, {
        forceNew: false,
        reason: `desconectado: ${reason}`
      });
    });

    client.on('call', async (call) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      await this.handleIncomingCall(userId, connectionId, call);
    });

    client.on('message', async (message) => {
      if (!this.isCurrent(connectionId, client, generation)) return;
      await this.handleIncomingMessage(userId, connectionId, message).catch((err) =>
        console.error('Erro ao processar mensagem recebida:', err.message)
      );
    });

    this.armWatchdog(connectionId, userId, INIT_TIMEOUT_MS, client, generation);

    const hardCeiling = setTimeout(() => {
      this.hardCeilingTimers.delete(connectionId);
      if (!this.isCurrent(connectionId, client, generation)) return;
      if (this.authenticatedFlags.get(connectionId) || this.readyFlags.get(connectionId)) return;
      this.handleSessionFailure(
        connectionId,
        userId,
        `teto de segurança de ${HARD_CEILING_MS / 1000}s atingido`,
        { client, generation }
      ).catch((err) => console.error(`Erro no teto de segurança ${connectionId}:`, err.message));
    }, HARD_CEILING_MS);
    this.hardCeilingTimers.set(connectionId, hardCeiling);

    client
      .initialize()
      .then(() => {
        console.log(`🚀 [${connectionId}] initialize() concluído`);
        // A sessão foi apagada/substituída ENQUANTO o navegador ainda abria: ele terminou de subir "sozinho"
        // e ficaria ligado na memória para sempre. Fecha agora.
        if (!this.isCurrent(connectionId, client, generation)) this.disposeStaleClient(connectionId, client);
      })
      .catch((error) => {
        if (!this.isCurrent(connectionId, client, generation)) {
          this.disposeStaleClient(connectionId, client);
          return;
        }
        console.error(`Erro ao inicializar sessão WhatsApp ${connectionId}:`, error.message);
        this.handleSessionFailure(connectionId, userId, `initialize() rejeitou: ${error.message}`, {
          client,
          generation
        }).catch((err) => console.error(`Erro tratando initialize ${connectionId}:`, err.message));
      })
      .finally(() => {
        if (this.generations.get(connectionId) === generation) this.initializing.delete(connectionId);
      });

    return client;
  }

  /**
   * Desde a migração para LID, mensagens recebidas podem vir de "123@lid" em
   * vez de "5511...@c.us". Aqui convertemos para o número de telefone real.
   */
  async resolveIncomingPhone(connectionId, message) {
    const from = String(message.from || '');

    if (from.endsWith('@c.us')) return from.replace('@c.us', '');
    if (!from.endsWith('@lid')) return from.replace(/@.*$/, '') || null;

    const client = this.clients.get(connectionId);

    try {
      if (client) {
        const [info] = (await client.getContactLidAndPhone([from])) || [];
        if (info?.pn) return String(info.pn).replace(/@.*$/, '');
      }
    } catch {
      // tenta o próximo método
    }

    try {
      const contact = await message.getContact();
      const serialized = contact?.id?._serialized || contact?.id?.$1 || '';
      if (serialized.endsWith('@c.us')) return serialized.replace('@c.us', '');
    } catch {
      // sem telefone resolvido
    }

    return null;
  }

  /**
   * Grava no disco o anexo baixado. Áudio do WhatsApp (OGG/Opus) é convertido para M4A quando há ffmpeg,
   * para tocar também no Safari/iPhone. Devolve { fields } ou { reason }.
   */
  async saveIncomingMedia(userId, message, media) {
    const buffer = Buffer.from(media.data, 'base64');
    if (buffer.length > chatMediaService.MAX_RECEIVE_BYTES) {
      return { reason: `arquivo muito grande (${buffer.length} bytes)` };
    }
    let fields = chatMediaService.saveBuffer(
      userId,
      buffer,
      media.mimetype,
      media.filename || (message.type === 'sticker' ? 'figurinha.webp' : null)
    );

    if (fields.mediaType === 'audio' && !/^audio\/(mp4|mpeg|aac)/.test(fields.mediaMime)) {
      try {
        const original = chatMediaService.resolvePath(fields.mediaPath);
        const converted = await audioConvertService.convertToM4a(original);
        if (converted) {
          const relative = `${fields.mediaPath}.m4a`;
          fs.renameSync(converted, chatMediaService.resolvePath(relative));
          fs.rmSync(original, { force: true });
          fields = {
            ...fields,
            mediaPath: relative,
            mediaMime: 'audio/mp4',
            mediaName: `${String(fields.mediaName || 'audio').replace(/\.[a-z0-9]{1,5}$/i, '')}.m4a`,
            mediaSize: fs.statSync(chatMediaService.resolvePath(relative)).size
          };
        }
      } catch (err) {
        console.warn(`⚠️ Conversão do áudio recebido falhou (${err.message}); mantendo o original.`);
      }
    }
    return { fields };
  }

  /**
   * Botão "Tentar baixar de novo": busca a mensagem de novo no WhatsApp e baixa o anexo.
   * Procura entre as conexões nativas da conta que estão ativas.
   */
  async retryMediaDownload(userId, waMessageId) {
    const connections = await prisma.whatsappConnection.findMany({ where: { userId, status: 'conectado' } });
    let lastReason = 'nenhuma conexão WhatsApp ativa encontrada';
    for (const connection of connections) {
      const client = this.clients.get(connection.id);
      if (!client || !this.readyFlags.get(connection.id)) continue;
      try {
        const fresh = await withTimeout(client.getMessageById(waMessageId), 15000, 'busca da mensagem demorou demais');
        this.backfillMessageId(fresh);
        if (!fresh || !fresh.hasMedia) {
          lastReason = 'o WhatsApp não tem mais esta mensagem com anexo (muito antiga?)';
          continue;
        }
        const result = await this.downloadIncomingMedia(connection.id, fresh);
        if (!result.media?.data) {
          lastReason = result.reason || 'o WhatsApp não liberou o arquivo';
          continue;
        }
        const saved = await this.saveIncomingMedia(userId, fresh, result.media);
        if (saved.fields) return { fields: saved.fields };
        lastReason = saved.reason;
      } catch (err) {
        lastReason = err.message;
      }
    }
    return { reason: lastReason };
  }

  /**
   * Chamada de voz/vídeo recebida. O WhatsApp Web (QR Code) NÃO consegue atender — isso é uma limitação do
   * próprio WhatsApp. O sistema registra a chamada na conversa para você ligar de volta pelo celular/telefone.
   */
  async handleIncomingCall(userId, connectionId, call) {
    try {
      if (call.isGroup) return;
      const from = String(call.from || '');
      let phone = from.endsWith('@c.us') ? from.replace('@c.us', '') : null;
      if (!phone && from.endsWith('@lid')) {
        const client = this.clients.get(connectionId);
        const [info] = (client && (await client.getContactLidAndPhone([from]).catch(() => null))) || [];
        if (info?.pn) phone = String(info.pn).replace(/@.*$/, '');
      }
      if (!phone) return;

      const lead = await prisma.lead.findFirst({ where: { userId, phone: { contains: phone } } });
      if (!lead) return;

      const kind = call.isVideo ? 'vídeo' : 'voz';
      const savedMessage = await prisma.message.create({
        data: {
          leadId: lead.id,
          direction: 'entrada',
          channel: 'whatsapp',
          body: `📞 Chamada de ${kind} recebida pelo WhatsApp (não atendida). Ligue de volta pelo botão 📞 Ligar ou pelo celular.`
        }
      });
      const io = global.socketIoInstance;
      if (io) io.to(`user:${userId}`).emit('whatsapp:message', { leadId: lead.id, message: savedMessage });
    } catch (err) {
      console.warn(`⚠️ [${connectionId}] Não consegui registrar a chamada recebida: ${err.message}`);
    }
  }

  /** Texto mostrado no chat quando o anexo chegou mas não pôde ser salvo (diz QUAL tipo de anexo era). */
  mediaFailureLabel(message, reason) {
    const type = String(message.type || '').toLowerCase();
    const names = { ptt: 'Áudio', audio: 'Áudio', image: 'Foto', video: 'Vídeo', document: 'Documento', sticker: 'Figurinha' };
    const name = names[type] || 'Anexo';
    const why = reason ? ` Motivo: ${String(reason).slice(0, 140)}.` : '';
    return `[${name} recebido, mas não foi possível baixar.${why} Use "Tentar baixar de novo" ou veja no WhatsApp do celular]`;
  }

  /**
   * Identificador da mensagem no WhatsApp. O WhatsApp Web (atualização de jul/2026) passou a expor o
   * id como "$1" em vez de "_serialized"; sem ele o download falha com o erro opaco "r: r".
   * Também reconstrói o id a partir de fromMe/remote/id quando necessário.
   */
  waMessageKey(message) {
    const id = message?.id || message?._data?.id || {};
    const remote = typeof id.remote === 'string' ? id.remote : id.remote?._serialized || id.remote?.$1;
    return id._serialized || id.$1 || (remote && id.id ? `${id.fromMe ? 'true' : 'false'}_${remote}_${id.id}` : null);
  }

  /** Garante que message.id._serialized exista (a biblioteca whatsapp-web.js ainda lê esse campo). */
  backfillMessageId(message) {
    try {
      const key = this.waMessageKey(message);
      if (key && message.id && !message.id._serialized) message.id._serialized = key;
      return key;
    } catch {
      return null;
    }
  }

  /**
   * Plano B de download, direto na página do WhatsApp Web (sem passar pelo downloadMedia da biblioteca,
   * que quebra quando o WhatsApp muda). Devolve { media } ou { reason } com o erro REAL da página.
   */
  async downloadViaPage(connectionId, message) {
    const client = this.clients.get(connectionId);
    const msgKey = this.waMessageKey(message);
    if (!client?.pupPage) return { reason: 'sessão do WhatsApp indisponível' };
    if (!msgKey) return { reason: 'a mensagem veio sem identificador' };
    try {
      const out = await withTimeout(
        client.pupPage.evaluate(async (msgId) => {
          try {
            const msgs = window.require('WAWebCollections').Msg;
            const msg = msgs.get(msgId) || (await msgs.getMessagesById([msgId]))?.messages?.[0];
            if (!msg) return { error: 'mensagem não encontrada no WhatsApp Web' };
            if (!msg.mediaData) return { error: 'mensagem sem dados de anexo' };
            if (msg.mediaData.mediaStage !== 'RESOLVED') {
              await msg.downloadMedia({ downloadEvenIfExpensive: true, rmrReason: 1 });
            }
            const stage = String(msg.mediaData.mediaStage || '');
            if (stage.includes('ERROR') || stage === 'FETCHING') return { error: `anexo em estado ${stage}` };

            let manager = null;
            try { manager = window.require('WAWebDownloadManager').downloadManager; } catch (e) { /* tenta o outro caminho */ }
            manager = manager || (window.Store && window.Store.DownloadManager);
            if (!manager) return { error: 'gerenciador de download do WhatsApp Web não encontrado' };

            const decrypted = await manager.downloadAndMaybeDecrypt({
              directPath: msg.directPath,
              encFilehash: msg.encFilehash,
              filehash: msg.filehash,
              mediaKey: msg.mediaKey,
              mediaKeyTimestamp: msg.mediaKeyTimestamp,
              type: msg.type,
              mimetype: msg.mimetype,
              signal: new AbortController().signal
            });
            const bytes = new Uint8Array(decrypted);
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            return { data: btoa(binary), mimetype: msg.mimetype, filename: msg.filename || null };
          } catch (e) {
            return { error: String((e && (e.message || e.name)) || e) };
          }
        }, msgKey),
        60000,
        'download pela página demorou demais'
      );
      if (out?.data) return { media: { data: out.data, mimetype: out.mimetype, filename: out.filename } };
      return { reason: out?.error || 'a página não devolveu o arquivo' };
    } catch (err) {
      return { reason: String(err.message || err) };
    }
  }

  /**
   * Baixa a mídia recebida com até 3 tentativas. O WhatsApp Web às vezes ainda não terminou de
   * liberar o arquivo quando a mensagem chega (principalmente áudios e fotos grandes): a primeira
   * tentativa devolve vazio. Esperamos um pouco, buscamos a mensagem de novo e tentamos outra vez.
   */
  async downloadIncomingMedia(connectionId, message) {
    const attempts = [0, 2500, 6000, 15000];
    let current = message;
    let lastReason = 'o WhatsApp não liberou o arquivo';
    this.backfillMessageId(message);

    for (let i = 0; i < attempts.length; i += 1) {
      if (attempts[i] > 0) await new Promise((resolve) => setTimeout(resolve, attempts[i]));
      try {
        const media = await withTimeout(current.downloadMedia(), 30000, 'download de mídia demorou demais');
        if (media?.data) return { media };
        lastReason = 'o WhatsApp devolveu o anexo vazio';
      } catch (err) {
        lastReason = err.message;
      }

      // Antes da próxima tentativa, busca a mensagem de novo (traz os dados de mídia atualizados).
      const client = this.clients.get(connectionId);
      const id = this.waMessageKey(message);
      if (client && id && i < attempts.length - 1) {
        try {
          // Abrir/atualizar a conversa faz o WhatsApp Web terminar de preparar o anexo (áudios são o caso típico).
          if (i >= 1) {
            const chat = await withTimeout(current.getChat(), 10000, 'abrir a conversa demorou demais');
            await withTimeout(chat.fetchMessages({ limit: 15 }), 15000, 'atualizar a conversa demorou demais').catch(() => null);
          }
        } catch (_) {
          /* tenta mesmo assim */
        }
        console.warn(`⚠️ [${connectionId}] Anexo ${message.type || ''} ainda não baixou (tentativa ${i + 1}/${attempts.length}): ${lastReason}`);
        try {
          const fresh = await withTimeout(client.getMessageById(id), 10000, 'busca da mensagem demorou demais');
          if (fresh) current = fresh;
        } catch (_) {
          /* segue com a mensagem original */
        }
      }
    }

    // Plano B: baixa direto pela página do WhatsApp Web e traz o motivo real do erro.
    const viaPage = await this.downloadViaPage(connectionId, message);
    if (viaPage.media) return viaPage;
    return { media: null, reason: `${lastReason}; pela página: ${viaPage.reason}` };
  }

  async handleIncomingMessage(userId, connectionId, message) {
    if (message.fromMe) return;
    const from = String(message.from || '');
    if (from.endsWith('@g.us') || from === 'status@broadcast' || from.endsWith('@newsletter')) return;

    const phone = await this.resolveIncomingPhone(connectionId, message);
    const text = message.body || '';

    // Foto, vídeo, áudio, documento ou figurinha: baixa e guarda o arquivo.
    // (Antes, mensagem sem texto era descartada — por isso o chat "não recebia" mídia.)
    let mediaFields = {};
    let mediaFailReason = null;
    if (message.hasMedia) {
      const result = await this.downloadIncomingMedia(connectionId, message);
      if (result.media?.data) {
        try {
          const saved = await this.saveIncomingMedia(userId, message, result.media);
          if (saved.fields) mediaFields = saved.fields;
          else mediaFailReason = saved.reason;
        } catch (err) {
          mediaFailReason = `não consegui gravar o arquivo no disco: ${err.message}`;
        }
      } else {
        mediaFailReason = result.reason || 'o WhatsApp não liberou o arquivo';
      }
      if (mediaFailReason) {
        console.warn(`⚠️ [${connectionId}] Anexo (${message.type || 'mídia'}) não baixado: ${mediaFailReason}`);
      }
    }

    if (!text && !mediaFields.mediaPath) {
      // Mídia que não foi possível baixar: registra um aviso para a mensagem não "sumir".
      if (!message.hasMedia) return;
    }
    if (!phone) {
      console.warn(`⚠️ [${connectionId}] Mensagem recebida de ${from} sem telefone resolvido (LID) — ignorada.`);
      return;
    }

    let lead = await prisma.lead.findFirst({ where: { userId, phone: { contains: phone } } });

    if (!lead) {
      const contact = await message.getContact().catch(() => null);
      lead = await prisma.lead.create({
        data: {
          userId,
          name: contact?.pushname || contact?.name || phone,
          phone,
          consentSource: 'whatsapp_organico',
          status: 'novo'
        }
      });
    }

    const savedMessage = await prisma.message.create({
      data: {
        leadId: lead.id,
        direction: 'entrada',
        channel: 'whatsapp',
        body: text || (message.hasMedia && !mediaFields.mediaPath ? this.mediaFailureLabel(message, mediaFailReason) : ''),
        ...mediaFields,
        // Anexo que não baixou: guarda o id da mensagem no WhatsApp para o botão "Tentar baixar de novo".
        ...(message.hasMedia && !mediaFields.mediaPath && this.waMessageKey(message)
          ? { mediaMime: PENDING_MEDIA_MIME, mediaName: this.waMessageKey(message) }
          : {})
      }
    });

    const io = global.socketIoInstance;
    if (io) io.to(`user:${userId}`).emit('whatsapp:message', { leadId: lead.id, message: savedMessage });

    // Descobre a campanha/origem do lead e deixa o robô responder (se ativo).
    const ctx = message._data?.ctwaContext || message.rawData?.ctwaContext || null;
    const referral = ctx
      ? { sourceId: ctx.sourceId || ctx.source_id, sourceUrl: ctx.sourceUrl || ctx.source_url, headline: ctx.title || ctx.headline }
      : null;
    if (!text) return; // só mídia: o robô responde apenas a mensagens de texto
    await require('../campaignBotService').handleIncoming({
      userId,
      connectionId,
      lead,
      text,
      referral,
      sendReply: (replyText) => this.sendMessage(connectionId, lead.phone, replyText, null, { sendSeen: true })
    });
  }

  buildSendError(error, fallbackMessage = 'Falha ao enviar mensagem pelo WhatsApp.') {
    const raw = String(error?.message || error || '');
    const err = new Error(raw || fallbackMessage);
    err.status = error?.status || 502;
    err.isConnectionError = CONNECTION_ERROR_REGEX.test(raw);
    if (error?.code) err.code = error.code;
    return err;
  }

  /** Normaliza para o formato internacional (assume Brasil quando vier sem DDI). */
  normalizePhoneDigits(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.startsWith('00')) digits = digits.slice(2);
    // 10 ou 11 dígitos = DDD + número, sem o 55 do Brasil.
    if (digits.length === 10 || digits.length === 11) digits = `55${digits}`;
    return digits;
  }

  /**
   * Resolve o destino ANTES de enviar. É isto que corrige o erro
   * "No LID for user": o WhatsApp Web agora endereça usuários por LID, e o
   * envio falha se o mapeamento telefone -> LID ainda não existe no navegador.
   * getNumberId() consulta o servidor (e trata o 9º dígito do Brasil) e
   * getContactLidAndPhone() força o WhatsApp Web a registrar o LID.
   */
  async resolveTarget(client, digits) {
    let numberId;
    try {
      numberId = await withTimeout(
        client.getNumberId(digits),
        RESOLVE_TIMEOUT_MS,
        'Tempo esgotado ao consultar o número no WhatsApp.'
      );
    } catch (error) {
      throw this.buildSendError(error, 'Não foi possível consultar o número no WhatsApp.');
    }

    if (!numberId) {
      const err = new Error('Este número não possui WhatsApp.');
      err.status = 422;
      err.code = 'NOT_ON_WHATSAPP';
      err.isConnectionError = false;
      throw err;
    }

    const pnId = numberId._serialized || `${numberId.user}@${numberId.server}`;
    let lidId = numberId.server === 'lid' ? pnId : null;

    try {
      const [info] = (await withTimeout(client.getContactLidAndPhone([pnId]), 15000, 'lid timeout')) || [];
      if (info?.lid) lidId = info.lid;
    } catch {
      // Não é fatal: o envio ainda pode funcionar sem o LID explícito.
    }

    return { pnId, lidId };
  }

  async sendMessage(connectionId, toPhone, text, mediaFilePath = null, options = {}) {
    const client = this.clients.get(connectionId);
    const ready = this.readyFlags.get(connectionId);

    if (!client || !ready) {
      const err = new Error(
        'Esta conexão de WhatsApp não está pronta para envio. Verifique em Conexões e aguarde o status CONECTADO.'
      );
      err.status = 409;
      err.isConnectionError = true;
      throw err;
    }

    let state = null;
    try {
      state = await withTimeout(client.getState(), HEALTH_CHECK_TIMEOUT_MS, 'getState timeout');
    } catch (error) {
      this.healthMisses.set(connectionId, HEALTH_MAX_MISSES - 1); // acelera a recuperação
      const err = new Error(`Sessão WhatsApp indisponível: ${error.message}`);
      err.status = 409;
      err.isConnectionError = true;
      throw err;
    }

    if (state !== 'CONNECTED') {
      const err = new Error(`Sessão WhatsApp não está conectada (estado: ${state || 'desconhecido'}).`);
      err.status = 409;
      err.isConnectionError = true;
      throw err;
    }

    const digits = this.normalizePhoneDigits(toPhone);
    if (!digits) {
      const err = new Error('Telefone do lead inválido ou vazio.');
      err.status = 400;
      throw err;
    }

    if (mediaFilePath && !fs.existsSync(mediaFilePath)) {
      const err = new Error('Arquivo anexado não encontrado no servidor.');
      err.status = 500;
      throw err;
    }

    const sendOptions = { sendSeen: options.sendSeen === true };

    const sendTo = async (chatId) => {
      if (mediaFilePath) {
        // Mensagem de voz precisa do tipo COMPLETO "audio/ogg; codecs=opus"; só "audio/ogg" faz o
        // celular do contato mostrar o áudio como indisponível/sem tocar.
        const sendMime = options.asVoice ? 'audio/ogg; codecs=opus' : options.mediaMime;
        const media = buildMedia(mediaFilePath, sendMime, options.mediaName);
        const mediaSendOptions = { ...sendOptions, caption: text || '' };
        // Documentos (PDF, Word, Excel...) precisam ir como arquivo, não como foto.
        if (options.asDocument) mediaSendOptions.sendMediaAsDocument = true;
        if (options.asVoice) {
          // Mensagem de voz (balãozinho com onda). Se o WhatsApp recusar, reenvia como arquivo de áudio.
          try {
            return await client.sendMessage(chatId, media, { ...mediaSendOptions, sendAudioAsVoice: true });
          } catch (voiceError) {
            console.warn(`⚠️ [${connectionId}] Envio como mensagem de voz falhou (${voiceError.message}); reenviando como áudio.`);
          }
        }
        return client.sendMessage(chatId, media, mediaSendOptions);
      }
      return client.sendMessage(chatId, text || '', sendOptions);
    };

    const { pnId, lidId } = await this.resolveTarget(client, digits);

    try {
      return await sendTo(pnId);
    } catch (firstError) {
      const firstMessage = String(firstError?.message || firstError || '');

      if (!NO_LID_REGEX.test(firstMessage)) {
        if (DEAD_PAGE_REGEX.test(firstMessage)) this.healthMisses.set(connectionId, HEALTH_MAX_MISSES - 1);
        throw this.buildSendError(firstError);
      }

      // --- Recuperação do erro "No LID for user" ---
      console.warn(`⚠️ [${connectionId}] "No LID" ao enviar para ${digits}. Forçando resolução do LID e tentando de novo...`);

      // 1) reforça o mapeamento e tenta o número normal mais uma vez
      let refreshedLid = lidId;
      try {
        await sleep(1500);
        await client.getNumberId(digits);
        const [info] = (await client.getContactLidAndPhone([pnId])) || [];
        if (info?.lid) refreshedLid = info.lid;
        await sleep(1000);
        return await sendTo(pnId);
      } catch (secondError) {
        const secondMessage = String(secondError?.message || secondError || '');
        if (!NO_LID_REGEX.test(secondMessage)) throw this.buildSendError(secondError);
      }

      // 2) envia direto para o LID, quando conhecido
      if (refreshedLid && refreshedLid !== pnId) {
        try {
          return await sendTo(refreshedLid);
        } catch (thirdError) {
          throw this.buildSendError(thirdError);
        }
      }

      const err = new Error(
        'O WhatsApp não conseguiu resolver o identificador (LID) deste contato. Tente novamente mais tarde.'
      );
      err.status = 502;
      err.code = 'NO_LID';
      err.isConnectionError = false;
      throw err;
    }
  }

  async getStatus(connectionId) {
    const client = this.clients.get(connectionId);
    if (!client || !this.readyFlags.get(connectionId)) return 'desconectado';
    try {
      const state = await client.getState();
      return state === 'CONNECTED' ? 'conectado' : 'desconectado';
    } catch {
      return 'desconectado';
    }
  }

  async destroySession(connectionId, { permanent = false } = {}) {
    if (permanent) {
      // Conexão apagada de vez: se uma abertura dela estiver no meio do caminho, ela desiste sozinha.
      this.deleted.add(connectionId);
      setTimeout(() => this.deleted.delete(connectionId), 10 * 60 * 1000).unref?.();
    }
    this.clearTimers(connectionId);
    this.retryCounts.delete(connectionId);

    const client = this.clients.get(connectionId);
    await this.shutdownClient(connectionId, client, { clearFiles: true });

    // Sessão apagada de propósito: não deixa NADA dela guardado na memória do sistema.
    // (Eventos atrasados do Client antigo continuam ignorados: sem geração registrada, isCurrent() é falso.)
    this.owners.delete(connectionId);
    this.generations.delete(connectionId);
    this.retryCounts.delete(connectionId);
    this.initializing.delete(connectionId);
    this.clearTimers(connectionId);
  }

  async bootstrapExistingSessions() {
    this.startHealthMonitor();

    // Antes de abrir qualquer sessão: encerra Chromium que sobrou de um desligamento anterior (inclusive
    // de conexões já apagadas) e apaga pastas de sessão sem conexão — libera memória e disco.
    await this.reapOrphanBrowsers().catch((err) => console.error('Limpeza de navegadores órfãos:', err.message));

    const all = await prisma.whatsappConnection.findMany({ orderBy: { createdAt: 'asc' } });
    this.removeDanglingSessionDirs(new Set(all.map((c) => c.id)));

    // Restaura toda conexão que ainda tenha sessão salva em disco (mesmo que o
    // status esteja "desconectado"/"erro" por uma queda anterior) e as que
    // estavam ativas/pendentes.
    let connections = all.filter(
      (conn) =>
        ['conectado', 'pendente', 'desconectado'].includes(conn.status) ||
        this.hasSavedSession(conn.id)
    );

    // Driver sem navegador: sessões antigas (do Chromium) não valem para ele. Em vez de abrir um QR por
    // conexão no boot, marca como desconectadas; o usuário gera o QR delas quando quiser.
    if (USE_BAILEYS) {
      const semCredenciais = connections.filter((conn) => !this.hasSavedSession(conn.id));
      connections = connections.filter((conn) => this.hasSavedSession(conn.id));
      for (const conn of semCredenciais) {
        if (conn.status !== 'desconectado') await this.setStatus(conn.id, 'desconectado').catch(() => null);
        console.log(`ℹ️ [${conn.id}] Sem credenciais do novo driver: gere um novo QR em Conexões para reconectar.`);
      }
    }

    if (connections.length === 0) {
      console.log('ℹ️ Nenhuma sessão de WhatsApp para restaurar.');
      return;
    }

    console.log(`🔄 Restaurando ${connections.length} sessão(ões) de WhatsApp...`);
    for (const conn of connections) {
      await this.initSession({ id: conn.id, userId: conn.userId }).catch((err) =>
        console.error(`Falha ao restaurar sessão ${conn.id}:`, err.message)
      );

      // Sobe UMA sessão por vez: espera ficar pronta, pedir QR ou falhar (até
      // 2,5 min) antes de abrir o próximo Chromium. Abrir vários juntos deixa
      // a inicialização lenta e mais sujeita a falhar.
      const deadline = Date.now() + 150000;
      while (Date.now() < deadline) {
        if (this.readyFlags.get(conn.id) || this.qrFlags.get(conn.id) || !this.clients.has(conn.id)) break;
        await sleep(1000);
      }
      await sleep(2000);
    }
  }

  /** Pastas session-<id> de conexões que não existem mais no banco só ocupam disco. */
  removeDanglingSessionDirs(knownIds) {
    try {
      const root = this.getSessionsRoot();
      if (!fs.existsSync(root)) return;
      for (const name of fs.readdirSync(root)) {
        const m = name.match(/^session-([0-9a-f-]{36})$/i);
        if (!m || knownIds.has(m[1]) || this.isSessionInUse(m[1])) continue;
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
        console.log(`🧹 Pasta de sessão sem conexão removida: ${name}`);
      }
    } catch (err) {
      console.error('Limpeza de pastas de sessão:', err.message);
    }
  }

  // ==================== MONITOR DE SAÚDE ====================

  startHealthMonitor() {
    if (this.healthTimer) return;
    this.healthTick = 0;
    this.healthTimer = setInterval(() => {
      this.healthTick += 1;
      if (this.healthTick % 2 === 0) {
        this.reapOrphanBrowsers().catch((err) => console.error('Limpeza de navegadores órfãos:', err.message));
      }
      if (this.healthTick % 5 === 0) this.logCapacity().catch(() => null);
      this.runHealthCheck().catch((err) => console.error('Erro no monitor de saúde do WhatsApp:', err.message));
    }, HEALTH_INTERVAL_MS);
    console.log('✅ Monitor de saúde do WhatsApp ativo (1 min)');
  }

  async runHealthCheck() {
    if (this.healthRunning || this.shuttingDown) return;
    this.healthRunning = true;

    try {
      for (const [connectionId, client] of Array.from(this.clients.entries())) {
        if (!this.readyFlags.get(connectionId) || this.destroying.has(connectionId)) continue;

        const generation = this.generations.get(connectionId);
        const userId = this.owners.get(connectionId);
        let state = null;

        try {
          state = await withTimeout(client.getState(), HEALTH_CHECK_TIMEOUT_MS, 'getState timeout');
        } catch (error) {
          state = `erro: ${error.message}`;
        }

        if (state === 'CONNECTED') {
          this.healthMisses.delete(connectionId);
          continue;
        }

        const misses = (this.healthMisses.get(connectionId) || 0) + 1;
        this.healthMisses.set(connectionId, misses);
        console.warn(`⚠️ [${connectionId}] Monitor de saúde: estado "${state}" (${misses}/${HEALTH_MAX_MISSES})`);

        if (misses >= HEALTH_MAX_MISSES && userId) {
          this.healthMisses.delete(connectionId);
          await this.handleSessionFailure(connectionId, userId, `monitor de saúde: estado "${state}"`, {
            client,
            generation
          }).catch((err) => console.error(`Erro recuperando sessão ${connectionId}:`, err.message));
        }
      }
    } finally {
      this.healthRunning = false;
    }
  }

  // ==================== ENCERRAMENTO SEGURO ====================

  /**
   * Fecha todos os navegadores com segurança ao encerrar o servidor (Ctrl+C,
   * fechar a janela do terminal, etc.). Preserva os arquivos de sessão, então
   * na próxima inicialização NÃO é preciso ler o QR de novo.
   */
  async shutdownAll({ timeoutMs = 8000 } = {}) {
    this.shuttingDown = true;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;

    const entries = Array.from(this.clients.entries());
    for (const [id] of entries) this.clearTimers(id);

    await Promise.race([
      Promise.all(entries.map(([id, client]) => this.shutdownClient(id, client, { clearFiles: false }).catch(() => null))),
      sleep(timeoutMs)
    ]);

    // Último recurso: derruba qualquer Chromium que tenha sobrado.
    await Promise.race([
      Promise.all(entries.map(([id]) => this.killOrphanBrowsers(id))),
      sleep(4000)
    ]);
  }
}

module.exports = new NativeWhatsappService();