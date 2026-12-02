const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

class StorageMock {
    constructor() {
        this.values = new Map();
    }

    get length() {
        return this.values.size;
    }

    key(index) {
        return Array.from(this.values.keys())[index] || null;
    }

    getItem(key) {
        return this.values.has(String(key)) ? this.values.get(String(key)) : null;
    }

    setItem(key, value) {
        this.values.set(String(key), String(value));
    }

    removeItem(key) {
        this.values.delete(String(key));
    }
}

class ElementMock {
    constructor(id, document) {
        this.id = id || "";
        this.ownerDocument = document;
        this.children = [];
        this.listeners = {};
        this.hidden = false;
        this.checked = false;
        this.disabled = false;
        this.removed = false;
        this.attributes = {};
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    addEventListener(name, callback) {
        this.listeners[name] = callback;
    }

    appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        if (child.id) this.ownerDocument.elements.set(child.id, child);
        return child;
    }

    querySelector(selector) {
        if (selector[0] === "#") {
            const id = selector.slice(1);
            if (!this.childrenById) this.childrenById = new Map();
            if (!this.childrenById.has(id)) {
                const child = new ElementMock(id, this.ownerDocument);
                this.childrenById.set(id, child);
                this.ownerDocument.elements.set(id, child);
            }
            return this.childrenById.get(id);
        }
        const className = selector.slice(1);
        return this.children.find(child =>
            String(child.className || "").split(/\s+/).includes(className)
        ) || null;
    }

    focus() {}

    click() {
        if (this.listeners.click) this.listeners.click({ target: this });
    }

    remove() {
        this.removed = true;
        if (this.id) this.ownerDocument.elements.delete(this.id);
    }
}

class DocumentMock {
    constructor() {
        this.readyState = "complete";
        this.elements = new Map();
        this.head = new ElementMock("head", this);
        this.body = new ElementMock("body", this);
        this.footer = new ElementMock("footer", this);
        this.cookie = "";
    }

    createElement() {
        return new ElementMock("", this);
    }

    getElementById(id) {
        const element = this.elements.get(id);
        return element && !element.removed ? element : null;
    }

    querySelector(selector) {
        if (selector === "footer") return this.footer;
        return null;
    }

    querySelectorAll() {
        return [];
    }
}

function createStorageHelper(confirm = () => false) {
    const localStorage = new StorageMock();
    const sessionStorage = new StorageMock();
    const window = { confirm };
    const document = {
        readyState: "loading",
        addEventListener() {}
    };
    const context = {
        window,
        document,
        localStorage,
        sessionStorage,
        crypto: crypto.webcrypto,
        Date,
        Math,
        console
    };
    const source = fs.readFileSync(
        path.join(__dirname, "..", "frontend", "js", "privacy-consent.js"),
        "utf8"
    );
    vm.runInNewContext(source, context, { filename: "privacy-consent.js" });
    return { storage: window.meuFuturoStorage, localStorage, sessionStorage };
}

test("consentimento só ativa analytics após autorização e pode ser revogado", async () => {
    const localStorage = new StorageMock();
    const sessionStorage = new StorageMock();
    const document = new DocumentMock();
    const window = { confirm: () => true };
    const context = {
        window,
        document,
        localStorage,
        sessionStorage,
        crypto: crypto.webcrypto,
        Date,
        Math,
        console,
        setTimeout,
        clearTimeout,
        fetch: async () => ({
            ok: true,
            json: async () => ({
                analyticsMeasurementId: "G-TEST123",
                controllerName: "Responsável de teste",
                privacyContact: "privacidade@example.test"
            })
        })
    };
    const source = fs.readFileSync(
        path.join(__dirname, "..", "frontend", "js", "privacy-consent.js"),
        "utf8"
    );
    vm.runInNewContext(source, context, { filename: "privacy-consent.js" });
    await new Promise(resolve => setImmediate(resolve));

    let panel = document.getElementById("cookie-consent-banner");
    assert.ok(panel);
    assert.equal(
        document.head.children.filter(child =>
            String(child.src || "").includes("googletagmanager.com")
        ).length,
        0
    );
    assert.equal(panel.querySelector("#consent-analytics").checked, false);
    assert.equal(panel.querySelector("#consent-analytics").disabled, false);

    panel.querySelector("#consent-accept-all").click();
    const accepted = JSON.parse(localStorage.getItem("meu-futuro-cookie-consent-v2"));
    assert.equal(accepted.preferences, true);
    assert.equal(accepted.analytics, true);
    assert.equal(
        document.head.children.filter(child =>
            String(child.src || "").includes("googletagmanager.com")
        ).length,
        1
    );

    document.footer.querySelector(".cookie-consent-manage").click();
    panel = document.getElementById("cookie-consent-banner");
    panel.querySelector("#consent-reject").click();
    const rejected = JSON.parse(localStorage.getItem("meu-futuro-cookie-consent-v2"));
    assert.equal(rejected.preferences, false);
    assert.equal(rejected.analytics, false);
});

test("dados locais ficam isolados por conta e preferências respeitam a escolha", () => {
    const { storage, localStorage, sessionStorage } = createStorageHelper();
    localStorage.setItem("aluno", JSON.stringify({ id: 17, nome: "Conta A" }));
    localStorage.setItem("meuFuturoMetas", JSON.stringify(["legado"]));

    storage.setIdentity({ id: 17, nome: "Conta A" });
    assert.equal(storage.getItem("meuFuturoMetas"), JSON.stringify(["legado"]));

    storage.setIdentity({ id: 29, nome: "Conta B" });
    assert.equal(storage.getItem("meuFuturoMetas"), null);
    storage.setItem("meuFuturoMetas", JSON.stringify(["conta B"]));

    storage.setIdentity({ id: 17, nome: "Conta A" });
    assert.equal(storage.getItem("meuFuturoMetas"), JSON.stringify(["legado"]));

    storage.setItem("meu_futuro_tema_curriculo", "dark");
    const preferenceKey = "meu-futuro:conta:17:meu_futuro_tema_curriculo";
    assert.equal(sessionStorage.getItem(preferenceKey), "dark");
    assert.equal(localStorage.getItem(preferenceKey), null);

    localStorage.setItem("meu-futuro-cookie-consent-v2", JSON.stringify({
        version: 2,
        savedAt: Date.now(),
        necessary: true,
        preferences: true,
        analytics: false,
        marketing: false
    }));
    storage.setPreferencesAllowed(true);
    assert.equal(localStorage.getItem(preferenceKey), "dark");
    assert.equal(sessionStorage.getItem(preferenceKey), null);

    localStorage.setItem("meu-futuro-cookie-consent-v2", JSON.stringify({
        version: 2,
        savedAt: Date.now(),
        necessary: true,
        preferences: false,
        analytics: false,
        marketing: false
    }));
    storage.setPreferencesAllowed(false);
    assert.equal(localStorage.getItem(preferenceKey), null);
    assert.equal(storage.getItem("meu_futuro_tema_curriculo"), "dark");
});

test("recusar migração legada mantém dados sem associação entre contas", () => {
    const decisions = [false, false, true];
    const { storage, localStorage, sessionStorage } = createStorageHelper(
        () => decisions.shift()
    );
    const legacyCurriculum = JSON.stringify({ sobre: "dados antigos" });
    const legacyResult = JSON.stringify({ perfil: "resultado antigo" });
    localStorage.setItem("meuFuturoCurriculo", legacyCurriculum);
    sessionStorage.setItem("resultadoTeste", legacyResult);

    storage.setIdentity({ id: 17, nome: "Conta A" });
    assert.equal(storage.getItem("meuFuturoCurriculo"), null);
    assert.equal(storage.getSessionItem("resultadoTeste"), null);
    assert.equal(localStorage.getItem("meuFuturoCurriculo"), legacyCurriculum);

    storage.clearIdentity();
    storage.setIdentity({ id: 29, nome: "Conta B" });
    assert.equal(storage.getItem("meuFuturoCurriculo"), null);
    assert.equal(storage.getSessionItem("resultadoTeste"), null);
    assert.equal(localStorage.getItem("meuFuturoCurriculo"), legacyCurriculum);
    assert.equal(sessionStorage.getItem("resultadoTeste"), legacyResult);

    storage.clearIdentity();
    storage.setIdentity({ id: 41, nome: "Conta C" });
    assert.equal(storage.getItem("meuFuturoCurriculo"), legacyCurriculum);
    assert.equal(storage.getSessionItem("resultadoTeste"), legacyResult);
});
