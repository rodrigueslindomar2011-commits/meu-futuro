(() => {
    const CONSENT_KEY = "meu-futuro-cookie-consent-v1";
    const CONSENT_VERSION = 1;
    const PRIVACY_PAGES = [
        ["/privacidade.html", "Privacidade"],
        ["/termos.html", "Termos"],
        ["/cookies.html", "Cookies"]
    ];

    try {
        localStorage.removeItem("token");
    } catch (error) {
        console.error("Não foi possível limpar o token antigo do navegador:", error);
    }

    const main = document.querySelector("main");
    const skipLink = document.createElement("a");
    skipLink.className = "privacy-skip-link";
    skipLink.textContent = "Pular para o conteúdo principal";
    document.body.prepend(skipLink);

    if (main) {
        if (!main.id) {
            main.id = "main-content";
        }
        skipLink.href = `#${main.id}`;
    } else {
        skipLink.hidden = true;
    }

    const styleLink = document.createElement("link");
    styleLink.rel = "stylesheet";
    styleLink.href = "/css/privacy-consent.css";
    document.head.append(styleLink);

    const footer = document.createElement("nav");
    footer.className = "privacy-links";
    footer.setAttribute("aria-label", "Informações e privacidade");

    PRIVACY_PAGES.forEach(([href, label]) => {
        const link = document.createElement("a");
        link.href = href;
        link.textContent = label;
        footer.append(link);
    });

    const manageButton = document.createElement("button");
    manageButton.type = "button";
    manageButton.textContent = "Preferências de cookies";
    footer.append(manageButton);
    document.body.append(footer);

    const banner = document.createElement("section");
    banner.className = "privacy-banner";
    banner.setAttribute("role", "region");
    banner.setAttribute("aria-labelledby", "privacy-banner-title");
    banner.hidden = true;
    banner.innerHTML = `
        <div class="privacy-banner-copy">
            <h2 id="privacy-banner-title">Sua privacidade importa</h2>
            <p>
                Usamos armazenamento essencial para manter o site funcionando.
                Analytics é opcional e só será ativado com sua autorização.
                Leia nossa <a href="/privacidade.html">Política de Privacidade</a>
                e <a href="/cookies.html">Política de Cookies</a>.
            </p>
            <div class="privacy-preferences" hidden>
                <label>
                    <input type="checkbox" checked disabled>
                    Essenciais (sempre ativos)
                </label>
                <label>
                    <input type="checkbox" id="analytics-consent">
                    Analytics (Google Analytics 4, se configurado)
                </label>
            </div>
            <p class="privacy-config-status" role="status" aria-live="polite"></p>
        </div>
        <div class="privacy-banner-actions">
            <button type="button" class="privacy-reject">Apenas essenciais</button>
            <button type="button" class="privacy-customize">Personalizar</button>
            <button type="button" class="privacy-accept">Aceitar analytics</button>
            <button type="button" class="privacy-save" hidden>Salvar preferências</button>
        </div>
    `;
    document.body.append(banner);

    const preferences = banner.querySelector(".privacy-preferences");
    const analyticsCheckbox = banner.querySelector("#analytics-consent");
    const acceptButton = banner.querySelector(".privacy-accept");
    const status = banner.querySelector(".privacy-config-status");
    let measurementId = null;
    let currentConsent = null;

    function readConsent() {
        try {
            const value = JSON.parse(
                localStorage.getItem(CONSENT_KEY) || "null"
            );
            return value?.version === CONSENT_VERSION ? value : null;
        } catch (error) {
            console.error("Não foi possível ler preferências de cookies:", error);
            return null;
        }
    }

    function setAnalyticsConsent(granted) {
        if (!measurementId || !window.gtag) {
            return;
        }

        window[`ga-disable-${measurementId}`] = !granted;
        window.gtag("consent", "update", {
            analytics_storage: granted ? "granted" : "denied"
        });
    }

    function loadAnalytics() {
        if (
            !measurementId ||
            !/^G-[A-Z0-9]+$/i.test(measurementId) ||
            window.__meuFuturoAnalyticsLoaded
        ) {
            return;
        }

        window.__meuFuturoAnalyticsLoaded = true;
        window.dataLayer = window.dataLayer || [];
        window.gtag = function gtag() {
            window.dataLayer.push(arguments);
        };
        window[`ga-disable-${measurementId}`] = false;
        window.gtag("consent", "default", {
            analytics_storage: "denied"
        });
        window.gtag("js", new Date());
        window.gtag("config", measurementId, {
            anonymize_ip: true
        });

        const script = document.createElement("script");
        script.async = true;
        script.src =
            `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
        script.referrerPolicy = "no-referrer";
        script.onerror = () => {
            window.__meuFuturoAnalyticsLoaded = false;
            console.error("Não foi possível carregar o Google Analytics.");
        };
        document.head.append(script);
    }

    function saveConsent(analyticsGranted) {
        currentConsent = {
            version: CONSENT_VERSION,
            necessary: true,
            analytics: Boolean(analyticsGranted && measurementId),
            savedAt: new Date().toISOString()
        };

        try {
            localStorage.setItem(
                CONSENT_KEY,
                JSON.stringify(currentConsent)
            );
        } catch (error) {
            console.error("Não foi possível salvar preferências de cookies:", error);
            currentConsent.analytics = false;
        }

        if (currentConsent.analytics) {
            loadAnalytics();
            setAnalyticsConsent(true);
        } else {
            setAnalyticsConsent(false);
        }

        banner.hidden = true;
    }

    function showPreferences() {
        banner.hidden = false;
        preferences.hidden = false;
        analyticsCheckbox.checked = Boolean(currentConsent?.analytics);
        banner.querySelector(".privacy-customize").hidden = true;
        banner.querySelector(".privacy-accept").hidden = true;
        banner.querySelector(".privacy-save").hidden = false;
        banner.querySelector(".privacy-reject").textContent =
            "Recusar analytics";
        analyticsCheckbox.focus();
    }

    manageButton.addEventListener("click", showPreferences);
    banner.querySelector(".privacy-customize")
        .addEventListener("click", showPreferences);
    banner.querySelector(".privacy-reject")
        .addEventListener("click", () => saveConsent(false));
    banner.querySelector(".privacy-accept")
        .addEventListener("click", () => saveConsent(true));
    banner.querySelector(".privacy-save")
        .addEventListener("click", () => {
            saveConsent(analyticsCheckbox.checked);
        });

    async function loadPublicConfiguration() {
        try {
            const response = await fetch("/api/config/public", {
                headers: { Accept: "application/json" },
                cache: "no-store",
                credentials: "same-origin"
            });

            if (!response.ok) {
                throw new Error(`Configuração pública: HTTP ${response.status}`);
            }

            const config = await response.json();
            measurementId = config.analyticsMeasurementId || null;

            document.querySelectorAll("[data-legal-controller]")
                .forEach(element => {
                    element.textContent =
                        config.controllerName ||
                        "DADOS DO RESPONSÁVEL AINDA NÃO INFORMADOS";
                });

            document.querySelectorAll("[data-privacy-contact]")
                .forEach(element => {
                    const email =
                        config.privacyContact ||
                        "CONTATO DE PRIVACIDADE AINDA NÃO INFORMADO";
                    element.textContent = email;
                    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
                        element.href = `mailto:${email}`;
                    }
                });

            if (measurementId && /^G-[A-Z0-9]+$/i.test(measurementId)) {
                analyticsCheckbox.disabled = false;
                acceptButton.disabled = false;
                status.textContent =
                    "Analytics está disponível, mas permanece desligado até você autorizar.";
            } else {
                analyticsCheckbox.disabled = true;
                status.textContent =
                    "Analytics ainda não está configurado. Nenhum dado analítico será enviado.";
            }

            currentConsent = readConsent();
            if (currentConsent?.analytics) {
                loadAnalytics();
                setAnalyticsConsent(true);
            }
        } catch (error) {
            analyticsCheckbox.disabled = true;
            status.textContent =
                "Não foi possível carregar as configurações de privacidade. Analytics permanece desligado.";
            console.error("Erro carregando configurações de privacidade:", error);
        }
    }

    currentConsent = readConsent();
    if (!currentConsent) {
        banner.hidden = false;
    }

    loadPublicConfiguration();
})();
