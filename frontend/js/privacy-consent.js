(function () {
  "use strict";

  const CONSENT_KEY = "meu-futuro-cookie-consent-v2";
  const CONSENT_VERSION = 2;
  const CONSENT_MAX_AGE = 180 * 24 * 60 * 60 * 1000;
  const LEGACY_MIGRATION_DECLINED_KEY = "meu-futuro-legacy-migration-declined";
  const ACCOUNT_LOCAL_KEYS = [
    "meuFuturoMetas",
    "meuFuturoPlanejamento",
    "meuFuturoCustos",
    "meuFuturoMoradia",
    "meuFuturoFavoritos",
    "meuFuturoResultados",
    "meuFuturoQuestionario",
    "meuFuturoQuestionarioResultado",
    "meuFuturoCurriculo",
    "meuFuturoCurriculoRascunho",
    "meuFuturoHistorico",
    "meuFuturoCustos",
    "meu_futuro_curriculo",
    "meu_futuro_ia_curriculo",
    "profissaoSelecionada",
    "profissoesFavoritas",
    "bolsasSalvas",
    "favoritosProfissoes",
    "cidadeMoradiaMeuFuturo",
    "moradiasFavoritasMeuFuturo",
    "moradiaSelecionadaMeuFuturo",
    "dadosCurriculo",
    "meu_futuro_modelo_curriculo",
    "meu_futuro_tema_curriculo",
    "alunoId",
    "aluno_id",
    "usuarioId",
    "usuario_id",
    "userId",
    "alunoLogado",
    "usuarioLogado",
    "meuFuturoAluno",
    "resultadoTeste",
    "preferenciasUsuario"
  ];
  const ACCOUNT_SESSION_KEYS = ["resultadoTeste", "meuFuturoResultadoTeste"];
  const PREFERENCE_KEYS = ["meu_futuro_modelo_curriculo", "meu_futuro_tema_curriculo"];
  const IDENTITY_KEYS = ["aluno", "usuario", "alunoLogado", "usuarioLogado", "meuFuturoAluno"];

  function parseIdentity(value) {
    if (!value) return null;
    try {
      const parsed = JSON.parse(value);
      const account = parsed && (parsed.aluno || parsed.usuario || parsed);
      const id = account && (account.id || account.alunoId || account.usuarioId);
      return id === undefined || id === null ? null : String(id);
    } catch (error) {
      return null;
    }
  }

  function identityId() {
    for (let index = 0; index < IDENTITY_KEYS.length; index += 1) {
      const key = IDENTITY_KEYS[index];
      const id = parseIdentity(localStorage.getItem(key)) ||
        parseIdentity(sessionStorage.getItem(key));
      if (id) return id;
    }
    return null;
  }

  function legacyMigrationDeclinedFor(id) {
    return localStorage.getItem(LEGACY_MIGRATION_DECLINED_KEY) === String(id);
  }

  function visitId() {
    let id = sessionStorage.getItem("meu-futuro-visit-id");
    if (!id) {
      id = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now()) + "-" + Math.random().toString(36).slice(2);
      sessionStorage.setItem("meu-futuro-visit-id", id);
    }
    return id;
  }

  function accountPrefix(id) {
    return "meu-futuro:conta:" + id + ":";
  }

  function scopedKey(key, id) {
    return accountPrefix(id || identityId() || "visita-" + visitId()) + key;
  }

  function migrateLegacyLocalData(id) {
    if (legacyMigrationDeclinedFor(id)) return;
    ACCOUNT_LOCAL_KEYS.forEach(function (key) {
      const scoped = accountPrefix(id) + key;
      const legacy = localStorage.getItem(key);
      if (legacy !== null && localStorage.getItem(scoped) === null) {
        if (PREFERENCE_KEYS.indexOf(key) >= 0 && !preferenceConsentGranted()) {
          sessionStorage.setItem(scoped, legacy);
        } else {
          localStorage.setItem(scoped, legacy);
        }
        localStorage.removeItem(key);
      }
    });
    ["profissoesFavoritas", "profissoesFavoritas_" + id].forEach(function (key) {
      const scoped = accountPrefix(id) + key;
      const legacy = localStorage.getItem(key);
      if (legacy !== null && localStorage.getItem(scoped) === null) {
        localStorage.setItem(scoped, legacy);
        localStorage.removeItem(key);
      }
    });
  }

  function migrateLegacySessionData(id) {
    if (legacyMigrationDeclinedFor(id)) return;
    ACCOUNT_SESSION_KEYS.forEach(function (key) {
      const scoped = accountPrefix(id) + key;
      const legacy = sessionStorage.getItem(key);
      if (legacy !== null && sessionStorage.getItem(scoped) === null) {
        sessionStorage.setItem(scoped, legacy);
        sessionStorage.removeItem(key);
      }
    });
  }

  function hasUnownedLegacyData() {
    return ACCOUNT_LOCAL_KEYS.some(function (key) {
      return localStorage.getItem(key) !== null;
    }) || ACCOUNT_SESSION_KEYS.some(function (key) {
      return sessionStorage.getItem(key) !== null;
    });
  }

  function preferenceConsentGranted() {
    const stored = readConsent();
    return Boolean(stored && stored.preferences);
  }

  function movePreferenceStorage(granted) {
    const id = identityId();
    PREFERENCE_KEYS.forEach(function (key) {
      const scoped = scopedKey(key, id);
      const from = granted ? sessionStorage : localStorage;
      const to = granted ? localStorage : sessionStorage;
      const value = from.getItem(scoped);
      if (value !== null) {
        to.setItem(scoped, value);
        from.removeItem(scoped);
      }
    });
  }

  window.meuFuturoStorage = {
    getItem: function (key) {
      if (IDENTITY_KEYS.indexOf(key) >= 0) {
        return localStorage.getItem(key) || sessionStorage.getItem("aluno");
      }
      if (["aluno_id", "alunoId", "usuario_id", "usuarioId", "userId"].indexOf(key) >= 0) {
        return identityId();
      }
      const id = identityId();
      const scoped = scopedKey(key, id);
      let value = PREFERENCE_KEYS.indexOf(key) >= 0 && !preferenceConsentGranted()
        ? sessionStorage.getItem(scoped)
        : localStorage.getItem(scoped);
      if (value !== null) return value;
      if (id && !legacyMigrationDeclinedFor(id) && ACCOUNT_LOCAL_KEYS.indexOf(key) >= 0 && parseIdentity(localStorage.getItem("aluno")) === id) {
        value = localStorage.getItem(key);
        if (value !== null) {
          localStorage.setItem(scoped, value);
          localStorage.removeItem(key);
        }
      }
      return value;
    },
    setItem: function (key, value) {
      if (IDENTITY_KEYS.indexOf(key) >= 0) {
        this.setIdentity(value);
        return;
      }
      const scoped = scopedKey(key);
      if (PREFERENCE_KEYS.indexOf(key) >= 0 && !preferenceConsentGranted()) {
        sessionStorage.setItem(scoped, value);
      } else {
        localStorage.setItem(scoped, value);
      }
    },
    removeItem: function (key) {
      if (IDENTITY_KEYS.indexOf(key) >= 0) {
        this.clearIdentity();
        return;
      }
      const scoped = scopedKey(key);
      localStorage.removeItem(scoped);
      sessionStorage.removeItem(scoped);
    },
    getSessionItem: function (key) {
      const scoped = scopedKey(key);
      let value = sessionStorage.getItem(scoped);
      if (value === null && ACCOUNT_SESSION_KEYS.indexOf(key) >= 0) {
        const id = identityId();
        if (id && !legacyMigrationDeclinedFor(id) && parseIdentity(localStorage.getItem("aluno")) === id) {
          value = sessionStorage.getItem(key);
          if (value !== null) {
            sessionStorage.setItem(scoped, value);
            sessionStorage.removeItem(key);
          }
        }
      }
      return value;
    },
    setSessionItem: function (key, value) {
      sessionStorage.setItem(scopedKey(key), value);
    },
    removeSessionItem: function (key) {
      sessionStorage.removeItem(scopedKey(key));
    },
    setIdentity: function (value) {
      let user;
      try {
        user = typeof value === "string" ? JSON.parse(value) : value;
      } catch (error) {
        throw new Error("Não foi possível validar a conta para separar os dados locais.");
      }
      const id = user && (user.id || user.alunoId || user.usuarioId);
      if (id === undefined || id === null || String(id).length === 0) {
        throw new Error("A resposta de autenticação não contém um identificador de conta válido.");
      }
      const previousId = identityId();
      if (previousId) {
        migrateLegacyLocalData(previousId);
        migrateLegacySessionData(previousId);
      }
      if (hasUnownedLegacyData() && !legacyMigrationDeclinedFor(String(id))) {
        if (window.confirm(
          "Há dados locais antigos sem conta neste navegador. Se confirmar, eles serão associados a esta conta e podem incluir dados de outra pessoa. Continue apenas se reconhecer esses dados e este dispositivo não for compartilhado."
        )) {
          localStorage.removeItem(LEGACY_MIGRATION_DECLINED_KEY);
          migrateLegacyLocalData(String(id));
          migrateLegacySessionData(String(id));
        } else {
          localStorage.setItem(LEGACY_MIGRATION_DECLINED_KEY, String(id));
        }
      }
      IDENTITY_KEYS.forEach(function (key) {
        if (key !== "aluno") sessionStorage.removeItem(key);
        localStorage.removeItem(key);
      });
      sessionStorage.setItem("aluno", JSON.stringify(user));
      localStorage.setItem("aluno", JSON.stringify({
        id: String(id),
        nome: typeof user.nome === "string" ? user.nome : ""
      }));
    },
    clearIdentity: function () {
      const id = identityId();
      if (id) {
        migrateLegacyLocalData(id);
        migrateLegacySessionData(id);
      }
      IDENTITY_KEYS.forEach(function (key) {
        sessionStorage.removeItem(key);
        localStorage.removeItem(key);
      });
    },
    clearAccount: function (id) {
      const prefix = accountPrefix(String(id));
      [localStorage, sessionStorage].forEach(function (store) {
        for (let index = store.length - 1; index >= 0; index -= 1) {
          const key = store.key(index);
          if (key && key.indexOf(prefix) === 0) store.removeItem(key);
        }
      });
    },
    getCurrentAccountId: identityId,
    getAccountData: function (id) {
      const prefix = accountPrefix(String(id));
      const result = {};
      [localStorage, sessionStorage].forEach(function (store) {
        for (let index = 0; index < store.length; index += 1) {
          const key = store.key(index);
          if (!key || key.indexOf(prefix) !== 0) continue;
          const localKey = key.slice(prefix.length);
          const value = store.getItem(key);
          try {
            result[localKey] = JSON.parse(value);
          } catch (error) {
            result[localKey] = value;
          }
        }
      });
      return result;
    },
    setPreferencesAllowed: movePreferenceStorage
  };

  function readConsent() {
    try {
      const raw = localStorage.getItem(CONSENT_KEY);
      if (!raw) return null;
      const consent = JSON.parse(raw);
      if (!consent || consent.version !== CONSENT_VERSION ||
          typeof consent.analytics !== "boolean" ||
          typeof consent.preferences !== "boolean" ||
          typeof consent.marketing !== "boolean" ||
          typeof consent.savedAt !== "number" ||
          Date.now() - consent.savedAt > CONSENT_MAX_AGE) {
        return null;
      }
      return consent;
    } catch (error) {
      return null;
    }
  }

  const consent = readConsent();
  let analyticsId = "";
  let analyticsConfigurationError = "";
  let analyticsLoaded = false;

  function loadAnalytics() {
    if (analyticsLoaded || !/^G-[A-Z0-9]+$/i.test(analyticsId)) return;
    analyticsLoaded = true;
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () {
      window.dataLayer.push(arguments);
    };
    window.gtag("js", new Date());
    window.gtag("consent", "default", {
      analytics_storage: "denied",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied"
    });
    window.gtag("consent", "update", {
      analytics_storage: "granted",
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied"
    });
    window.gtag("config", analyticsId, { anonymize_ip: true });

    const script = document.createElement("script");
    script.async = true;
    script.src = "https://www.googletagmanager.com/gtag/js?id=" + encodeURIComponent(analyticsId);
    script.referrerPolicy = "no-referrer";
    script.onerror = function () {
      analyticsLoaded = false;
      script.remove();
    };
    document.head.appendChild(script);
  }

  function clearAnalyticsCookies() {
    document.cookie.split(";").forEach(function (item) {
      const name = item.split("=")[0].trim();
      if (/^_ga(?:_|$)|^_gid$|^_gat(?:_|$)/.test(name)) {
        document.cookie = name + "=; Max-Age=0; Path=/; SameSite=Lax";
      }
    });
  }

  function saveConsent(categories) {
    const next = {
      version: CONSENT_VERSION,
      savedAt: Date.now(),
      necessary: true,
      preferences: Boolean(categories.preferences),
      analytics: Boolean(categories.analytics) && /^G-[A-Z0-9]+$/i.test(analyticsId),
      marketing: false
    };
    try {
      localStorage.setItem(CONSENT_KEY, JSON.stringify(next));
    } catch (error) {
      const status = document.getElementById("cookie-consent-status");
      if (status) status.textContent = "Não foi possível salvar suas escolhas neste navegador. Verifique as configurações de armazenamento.";
      return false;
    }
    window.meuFuturoStorage.setPreferencesAllowed(next.preferences);
    if (typeof window.gtag === "function") {
      window.gtag("consent", "update", {
        analytics_storage: next.analytics ? "granted" : "denied",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied"
      });
    }
    if (next.analytics) {
      loadAnalytics();
    } else {
      clearAnalyticsCookies();
    }
    return true;
  }

  function initializeAccountConsent() {
    if (!consent) return;
    window.meuFuturoStorage.setPreferencesAllowed(consent.preferences);
    if (consent.analytics) loadAnalytics();
  }

  function createPanel() {
    const root = document.createElement("section");
    root.id = "cookie-consent-banner";
    root.className = "cookie-consent-banner";
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "Preferências de privacidade");
    root.setAttribute("aria-describedby", "cookie-consent-description");
    root.innerHTML = [
      '<div class="cookie-consent-content">',
      '<h2>Privacidade e cookies</h2>',
      '<p id="cookie-consent-description">Usamos armazenamento necessário para manter sua sessão e o funcionamento dos recursos. Preferências opcionais ficam desativadas até sua escolha. <a href="/privacidade.html">Aviso de Privacidade</a> · <a href="/cookies.html">Política de Cookies</a>.</p>',
      '<div id="cookie-consent-categories" class="cookie-consent-categories" hidden>',
      '<fieldset><legend>Escolha por categoria</legend>',
      '<label class="cookie-consent-category"><input type="checkbox" checked disabled><span><strong>Necessários</strong><small>Autenticação e segurança da sessão. Sempre ativos.</small></span></label>',
      '<label class="cookie-consent-category"><input id="consent-preferences" type="checkbox"><span><strong>Preferências</strong><small>Modelo e tema do currículo salvos neste navegador; não são cookies de terceiros.</small></span></label>',
      '<label class="cookie-consent-category"><input id="consent-analytics" type="checkbox"><span><strong>Análise</strong><small>Medição de uso por Google Analytics, somente se configurado e autorizado.</small></span></label>',
      '<label class="cookie-consent-category"><input id="consent-marketing" type="checkbox" disabled><span><strong>Marketing</strong><small>Não há ferramenta de marketing ativa.</small></span></label>',
      '</fieldset>',
      '</div>',
      '<p id="cookie-consent-status" class="cookie-consent-status" role="status" aria-live="polite" tabindex="-1"></p>',
      '<div class="cookie-consent-actions">',
      '<button type="button" class="cookie-consent-button cookie-consent-primary" id="consent-accept-all">Aceitar opcionais</button>',
      '<button type="button" class="cookie-consent-button" id="consent-reject">Rejeitar opcionais</button>',
      '<button type="button" class="cookie-consent-button" id="consent-customize">Personalizar</button>',
      '<button type="button" class="cookie-consent-button cookie-consent-primary" id="consent-save" hidden>Salvar escolhas</button>',
      '</div>',
      '</div>'
    ].join("");

    const storedConsent = readConsent();
    const preferences = root.querySelector("#consent-preferences");
    const analytics = root.querySelector("#consent-analytics");
    const marketing = root.querySelector("#consent-marketing");
    const categories = root.querySelector("#cookie-consent-categories");
    const customizeButton = root.querySelector("#consent-customize");
    const saveButton = root.querySelector("#consent-save");
    const acceptButton = root.querySelector("#consent-accept-all");
    const rejectButton = root.querySelector("#consent-reject");
    const status = root.querySelector("#cookie-consent-status");
    if (analyticsConfigurationError) status.textContent = analyticsConfigurationError;
    analytics.disabled = !/^G-[A-Z0-9]+$/i.test(analyticsId);
    if (storedConsent) {
      preferences.checked = storedConsent.preferences;
      analytics.checked = storedConsent.analytics;
      marketing.checked = false;
    }

    customizeButton.addEventListener("click", function () {
      categories.hidden = false;
      customizeButton.hidden = true;
      acceptButton.hidden = true;
      saveButton.hidden = false;
      preferences.focus();
    });
    acceptButton.addEventListener("click", function () {
      if (saveConsent({
        preferences: true,
        analytics: /^G-[A-Z0-9]+$/i.test(analyticsId)
      })) root.remove();
    });
    rejectButton.addEventListener("click", function () {
      if (saveConsent({ preferences: false, analytics: false, marketing: false })) root.remove();
    });
    saveButton.addEventListener("click", function () {
      if (saveConsent({
        preferences: preferences.checked,
        analytics: analytics.checked,
        marketing: marketing.checked
      })) root.remove();
      else status.focus();
    });
    return root;
  }

  function showBanner() {
    const existing = document.getElementById("cookie-consent-banner");
    if (existing) existing.remove();
    const banner = createPanel();
    document.body.appendChild(banner);
  }

  function installPreferenceLink() {
    const container = document.querySelector("footer") ||
      document.querySelector(".legal-content") ||
      document.body;
    if (container.querySelector(".cookie-consent-manage")) return;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "cookie-consent-manage";
    button.textContent = "Preferências de privacidade";
    button.addEventListener("click", showBanner);
    container.appendChild(button);
  }

  function finishConfigurationLoad() {
    const analytics = document.getElementById("consent-analytics");
    const status = document.getElementById("cookie-consent-status");
    const analyticsAvailable = /^G-[A-Z0-9]+$/i.test(analyticsId);
    if (analytics) {
      analytics.disabled = !analyticsAvailable;
      if (!analyticsAvailable) analytics.checked = false;
    }
    if (status && analyticsConfigurationError) {
      status.textContent = analyticsConfigurationError;
    }
    if (consent && consent.analytics && analyticsAvailable) {
      loadAnalytics();
    } else {
      clearAnalyticsCookies();
    }
  }

  function initialize() {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = "/css/privacy-consent.css";
    document.head.appendChild(stylesheet);
    initializeAccountConsent();
    installPreferenceLink();
    if (!consent) showBanner();

    const controller = typeof AbortController === "function"
      ? new AbortController()
      : null;
    const timeout = setTimeout(function () {
      if (controller) controller.abort();
    }, 5000);
    const options = {
      cache: "no-store",
      headers: { Accept: "application/json" }
    };
    if (controller) options.signal = controller.signal;
    fetch("/api/config/public", options)
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .then(function (config) {
        analyticsId = typeof config.analyticsMeasurementId === "string"
          ? config.analyticsMeasurementId.trim()
          : "";
        document.querySelectorAll("[data-legal-controller]").forEach(function (element) {
          element.textContent = config.controllerName ||
            "DADOS DO RESPONSÁVEL AINDA NÃO INFORMADOS";
        });
        document.querySelectorAll("[data-privacy-contact]").forEach(function (element) {
          const contact = typeof config.privacyContact === "string"
            ? config.privacyContact.trim()
            : "";
          const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
          if (emailPattern.test(contact)) {
            element.textContent = contact;
            element.href = "mailto:" + contact;
          } else {
            element.textContent = "CONTATO DE PRIVACIDADE AINDA NÃO INFORMADO";
            element.href = "/privacidade.html";
          }
        });
      })
      .catch(function (error) {
        console.error("Não foi possível carregar as configurações de privacidade:", error);
        analyticsConfigurationError = "Não foi possível verificar a configuração de analytics; essa categoria permanecerá desativada.";
      })
      .finally(function () {
        clearTimeout(timeout);
        finishConfigurationLoad();
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
