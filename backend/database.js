const { AsyncLocalStorage } = require("node:async_hooks");
const { Pool } = require("pg");

const AUTO_ID_TABLES = new Set([
    "alunos",
    "tokens_redefinicao_senha",
    "registros_consentimento",
    "perguntas",
    "resultados",
    "respostas_teste",
    "curriculos",
    "curriculo_experiencias",
    "curriculo_formacoes",
    "curriculo_cursos",
    "curriculo_habilidades",
    "curriculo_idiomas",
    "curriculo_projetos"
]);

function replacePlaceholders(sql) {
    let result = "";
    let parameterIndex = 0;
    let state = "normal";

    for (let index = 0; index < sql.length; index += 1) {
        const character = sql[index];
        const nextCharacter = sql[index + 1];

        if (state === "single") {
            result += character;
            if (character === "'" && nextCharacter === "'") {
                result += nextCharacter;
                index += 1;
            } else if (character === "'") {
                state = "normal";
            }
            continue;
        }

        if (state === "double") {
            result += character;
            if (character === '"' && nextCharacter === '"') {
                result += nextCharacter;
                index += 1;
            } else if (character === '"') {
                state = "normal";
            }
            continue;
        }

        if (state === "line-comment") {
            result += character;
            if (character === "\n") {
                state = "normal";
            }
            continue;
        }

        if (state === "block-comment") {
            result += character;
            if (character === "*" && nextCharacter === "/") {
                result += nextCharacter;
                index += 1;
                state = "normal";
            }
            continue;
        }

        if (character === "'") {
            state = "single";
            result += character;
        } else if (character === '"') {
            state = "double";
            result += character;
        } else if (character === "-" && nextCharacter === "-") {
            state = "line-comment";
            result += "--";
            index += 1;
        } else if (character === "/" && nextCharacter === "*") {
            state = "block-comment";
            result += "/*";
            index += 1;
        } else if (character === "?") {
            parameterIndex += 1;
            result += `$${parameterIndex}`;
        } else {
            result += character;
        }
    }

    return result;
}

function compilePostgresSql(sql, { returnInsertedId = false } = {}) {
    let compiled = String(sql)
        .replace(
            /\bdatetime\s*\(\s*'now'\s*,\s*'\+(\d+)\s+minutes?'\s*\)/gi,
            "CURRENT_TIMESTAMP + INTERVAL '$1 minutes'"
        )
        .replace(
            /\bINTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT\b/gi,
            "BIGSERIAL PRIMARY KEY"
        )
        .replace(
            /\b(aluno_id|resultado_id|pergunta_id|curriculo_id)\s+INTEGER\b/gi,
            "$1 BIGINT"
        )
        .replace(/\bDATETIME\b/gi, "TIMESTAMP");

    compiled = replacePlaceholders(compiled);

    if (returnInsertedId && !/\bRETURNING\b/i.test(compiled)) {
        const insert = compiled.match(/^\s*INSERT\s+INTO\s+["`]?([a-z_][a-z0-9_]*)/i);
        const table = insert && insert[1].toLowerCase();
        if (table && AUTO_ID_TABLES.has(table)) {
            compiled = compiled.replace(/;\s*$/, "");
            compiled += " RETURNING id";
        }
    }

    return compiled;
}

function callbackArguments(params, callback) {
    if (typeof params === "function") {
        return { params: [], callback: params };
    }
    return {
        params: params === undefined ? [] : Array.isArray(params) ? params : [params],
        callback
    };
}

function lastInsertedId(result) {
    const value = result && result.rows && result.rows[0]
        ? result.rows[0].id
        : undefined;
    if (typeof value === "string" && /^\d+$/.test(value)) {
        const numeric = Number(value);
        return Number.isSafeInteger(numeric) ? numeric : value;
    }
    return value;
}

class PostgresDatabase {
    constructor(pool) {
        this.pool = pool;
        this.storage = new AsyncLocalStorage();
        this.lastSerializedStore = null;
        this.provider = "postgres";
    }

    _schedule(operation, callback, store = this.storage.getStore()) {
        const execute = async () => {
            let error = null;
            let result;
            try {
                result = await operation(store);
            } catch (caught) {
                error = caught;
            }

            if (callback) {
                const context = {
                    lastID: error ? undefined : lastInsertedId(result),
                    changes: error ? 0 : Number(result && result.rowCount) || 0
                };
                this.storage.run(store || {}, () => {
                    callback.call(context, error || null, result);
                });
            } else if (error) {
                console.error("Erro de banco de dados:", error.code || error.message);
            }
        };

        if (store && store.queue) {
            const task = store.queue.then(execute);
            store.queue = task.catch(() => {});
        } else {
            Promise.resolve().then(execute);
        }
        return this;
    }

    _execute(sql, params, store, returnInsertedId = false) {
        const statement = String(sql).trim();
        const transactionCommand = statement.match(
            /^(BEGIN(?:\s+IMMEDIATE|\s+TRANSACTION)?|COMMIT|END|ROLLBACK)\s*;?$/i
        );
        const command = transactionCommand
            ? transactionCommand[1].split(/\s+/)[0].toUpperCase()
            : "";

        if (/^PRAGMA\s+foreign_keys\s*=\s*ON\s*;?$/i.test(statement)) {
            return Promise.resolve({ rows: [], rowCount: 0 });
        }

        if (command === "BEGIN") {
            if (!store) {
                throw new Error("PostgreSQL transaction context is unavailable.");
            }
            if (store.client) {
                throw new Error("Nested database transactions are not supported.");
            }
            return this.pool.connect().then(async client => {
                try {
                    await client.query("BEGIN");
                    store.client = client;
                    return { rows: [], rowCount: 0 };
                } catch (error) {
                    client.release();
                    throw error;
                }
            });
        }

        const client = store && store.client;
        const queryable = client || this.pool;
        const query = compilePostgresSql(sql, { returnInsertedId });

        return queryable.query(query, params).then(result => {
            if ((command === "COMMIT" || command === "END" || command === "ROLLBACK") && client) {
                client.release();
                store.client = null;
            }
            return result;
        });
    }

    run(sql, params, callback) {
        const parsed = callbackArguments(params, callback);
        const command = String(sql).trim();
        let store = this.storage.getStore();

        if (/^BEGIN(?:\s+IMMEDIATE|\s+TRANSACTION)?\s*;?$/i.test(command) && !store) {
            store = { queue: Promise.resolve(), client: null };
            this.storage.run(store, () => {
                this._schedule(
                    currentStore => this._execute(sql, parsed.params, currentStore, true),
                    parsed.callback,
                    store
                );
            });
            return this;
        }

        return this._schedule(
            currentStore => this._execute(sql, parsed.params, currentStore, true),
            parsed.callback,
            store
        );
    }

    get(sql, params, callback) {
        const parsed = callbackArguments(params, callback);
        return this._schedule(
            store => this._execute(sql, parsed.params, store).then(result => ({
                rows: result.rows && result.rows.length ? [result.rows[0]] : [],
                rowCount: result.rowCount
            })),
            parsed.callback
                ? (error, result) => parsed.callback(error, result && result.rows[0])
                : undefined,
            this.storage.getStore()
        );
    }

    all(sql, params, callback) {
        const parsed = callbackArguments(params, callback);
        return this._schedule(
            store => this._execute(sql, parsed.params, store),
            parsed.callback
                ? (error, result) => parsed.callback(error, result ? result.rows : [])
                : undefined,
            this.storage.getStore()
        );
    }

    runAsync(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.run(sql, params, function (error) {
                if (error) {
                    reject(error);
                } else {
                    resolve({
                        lastID: this.lastID,
                        changes: this.changes
                    });
                }
            });
        });
    }

    getAsync(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
        });
    }

    allAsync(sql, params = []) {
        return new Promise((resolve, reject) => {
            this.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
        });
    }

    prepare(sql) {
        const database = this;
        let finalized = false;
        return {
            run(...args) {
                if (finalized) {
                    throw new Error("The prepared statement has already been finalized.");
                }
                const callback = typeof args[args.length - 1] === "function"
                    ? args.pop()
                    : undefined;
                const params = args.length === 1 && Array.isArray(args[0])
                    ? args[0]
                    : args;
                database.run(sql, params, callback);
                return this;
            },
            finalize(callback) {
                finalized = true;
                const store = database.storage.getStore();
                const finish = () => {
                    if (callback) {
                        callback.call({}, null);
                    }
                };
                if (store && store.queue) {
                    const task = store.queue.then(finish);
                    store.queue = task.catch(() => {});
                } else {
                    Promise.resolve().then(finish);
                }
                return this;
            }
        };
    }

    serialize(callback) {
        const currentStore = this.storage.getStore();
        if (currentStore) {
            callback();
            return this;
        }

        const store = { queue: Promise.resolve(), client: null };
        this.lastSerializedStore = store;
        this.storage.run(store, callback);
        return this;
    }

    configure() {
        return this;
    }

    async waitForIdle() {
        const store = this.lastSerializedStore;
        if (store) {
            while (true) {
                const pending = store.queue;
                await pending;
                if (pending === store.queue) {
                    break;
                }
            }
        }
        await this.pool.query("SELECT 1");
    }

    async transaction(callback, beginStatement = "BEGIN") {
        const currentStore = this.storage.getStore();
        if (currentStore && currentStore.client) {
            throw new Error("Nested database transactions are not supported.");
        }

        const store = currentStore || {
            queue: Promise.resolve(),
            client: null
        };

        const execute = async () => {
            const client = await this.pool.connect();
            store.client = client;
            try {
                await client.query(beginStatement);
                const result = await callback();
                await client.query("COMMIT");
                client.release();
                store.client = null;
                return result;
            } catch (error) {
                try {
                    await client.query("ROLLBACK");
                } catch (rollbackError) {
                    console.error(
                        "Erro revertendo transação PostgreSQL:",
                        rollbackError.code || rollbackError.message
                    );
                } finally {
                    client.release();
                    store.client = null;
                }
                throw error;
            }
        };

        return currentStore
            ? execute()
            : this.storage.run(store, execute);
    }

    close(callback) {
        this.pool.end().then(
            () => callback && callback(null),
            error => callback && callback(error)
        );
    }
}
function createSqliteDatabase(databasePath) {
    const sqlite3 = require("sqlite3").verbose();
    const database = new sqlite3.Database(databasePath);
    database.configure("busyTimeout", 10000);
    database.provider = "sqlite";
    database.waitForIdle = () => new Promise((resolve, reject) => {
        database.get("SELECT 1", error => error ? reject(error) : resolve());
    });
    database.runAsync = (sql, params = []) => new Promise((resolve, reject) => {
        database.run(sql, params, function (error) {
            if (error) {
                reject(error);
            } else {
                resolve({ lastID: this.lastID, changes: this.changes });
            }
        });
    });
    database.getAsync = (sql, params = []) => new Promise((resolve, reject) => {
        database.get(sql, params, (error, row) => error ? reject(error) : resolve(row));
    });
    database.allAsync = (sql, params = []) => new Promise((resolve, reject) => {
        database.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows));
    });
    database.transaction = async (callback, beginStatement = "BEGIN IMMEDIATE") => {
        await database.runAsync(beginStatement);
        try {
            const result = await callback();
            await database.runAsync("COMMIT");
            return result;
        } catch (error) {
            try {
                await database.runAsync("ROLLBACK");
            } catch (rollbackError) {
                console.error("Erro revertendo transação SQLite:", rollbackError.message);
            }
            throw error;
        }
    };
    return database;
}

function createPostgresDatabase({
    connectionString,
    ssl = { rejectUnauthorized: true },
    pool: injectedPool
}) {
    const pool = injectedPool || new Pool({
        connectionString,
        ssl,
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    });
    pool.on("error", error => {
        console.error(
            "Erro inesperado no pool PostgreSQL:",
            error.code || "código indisponível"
        );
    });
    return new PostgresDatabase(pool);
}

function createDatabase({
    provider = "sqlite",
    databasePath,
    databaseUrl,
    ssl
}) {
    if (provider === "sqlite") {
        if (!databasePath) {
            throw new Error("DATABASE_PATH não foi configurada para SQLite.");
        }
        return createSqliteDatabase(databasePath);
    }
    if (provider === "postgres") {
        if (!databaseUrl) {
            throw new Error("DATABASE_URL não foi configurada para PostgreSQL.");
        }
        return createPostgresDatabase({
            connectionString: databaseUrl,
            ssl: ssl === false ? false : { rejectUnauthorized: true }
        });
    }
    throw new Error("DATABASE_PROVIDER deve ser sqlite ou postgres.");
}

module.exports = {
    AUTO_ID_TABLES,
    PostgresDatabase,
    compilePostgresSql,
    createDatabase,
    createPostgresDatabase
};
