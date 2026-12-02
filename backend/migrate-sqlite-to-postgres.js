const fs = require("node:fs");
const path = require("node:path");
const sqlite3 = require("sqlite3").verbose();
const { createDatabase } = require("./database");

const TABLES = [
    "alunos",
    "perfis_cadastro",
    "versoes_autenticacao",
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
];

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

function openSqlite(filePath, mode = sqlite3.OPEN_READONLY) {
    return new Promise((resolve, reject) => {
        const database = new sqlite3.Database(filePath, mode, error => {
            if (error) {
                reject(error);
            } else {
                resolve(database);
            }
        });
    });
}

function sqliteAll(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.all(sql, params, (error, rows) =>
            error ? reject(error) : resolve(rows)
        );
    });
}

function sqliteGet(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.get(sql, params, (error, row) =>
            error ? reject(error) : resolve(row)
        );
    });
}

function closeSqlite(database) {
    return new Promise((resolve, reject) => {
        database.close(error => error ? reject(error) : resolve());
    });
}

async function createConsistentBackup(sourcePath, backupPath) {
    const source = path.resolve(sourcePath);
    const backup = path.resolve(backupPath);

    if (!path.isAbsolute(sourcePath) || !path.isAbsolute(backupPath)) {
        throw new Error("Os caminhos de origem e backup devem ser absolutos.");
    }
    if (source.toLowerCase() === backup.toLowerCase()) {
        throw new Error("O caminho de backup não pode ser o banco SQLite original.");
    }
    if (fs.existsSync(backup)) {
        throw new Error("O arquivo de backup já existe; nenhum arquivo foi sobrescrito.");
    }
    if (!fs.statSync(path.dirname(backup), { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error("O diretório de destino do backup não existe.");
    }

    const database = await openSqlite(source, sqlite3.OPEN_READONLY);
    try {
        await new Promise((resolve, reject) => {
            const operation = database.backup(backup);
            operation.step(-1, stepError => {
                operation.finish(finishError => {
                    const error = stepError || finishError;
                    error ? reject(error) : resolve();
                });
            });
        });
    } finally {
        await closeSqlite(database);
    }

    const copy = await openSqlite(backup, sqlite3.OPEN_READONLY);
    try {
        const integrity = await sqliteGet(copy, "PRAGMA integrity_check");
        if (!integrity || integrity.integrity_check !== "ok") {
            throw new Error("A cópia de backup não passou no integrity_check do SQLite.");
        }
    } finally {
        await closeSqlite(copy);
    }

    return backup;
}

async function sourceTables(database) {
    const rows = await sqliteAll(
        database,
        "SELECT name FROM sqlite_master WHERE type = 'table'"
    );
    return new Set(rows.map(row => row.name));
}

async function countRows(database, table) {
    const row = await database.getAsync(
        `SELECT COUNT(*) AS total FROM ${table}`
    );
    return Number(row.total);
}

function normalizeValue(value) {
    if (!(value instanceof Date)) {
        return value;
    }

    const pad = number => String(number).padStart(2, "0");
    return [
        `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`,
        `${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
    ].join(" ");
}

function normalizeRows(rows) {
    return rows.map(row => Object.fromEntries(
        Object.keys(row).sort().map(key => [key, normalizeValue(row[key])])
    ));
}

async function assertTargetReady(database, source) {
    const migration = await database.getAsync(
        "SELECT version FROM schema_migrations WHERE version = 1"
    );
    if (!migration) {
        throw new Error(
            "O banco staging não tem o esquema inicial; inicie o servidor uma vez usando DATABASE_PROVIDER=postgres."
        );
    }

    const sourceQuestions = await sqliteAll(
        source,
        "SELECT id, pergunta, alternativas FROM perguntas ORDER BY id"
    );
    const targetQuestions = await database.allAsync(
        "SELECT id, pergunta, alternativas FROM perguntas ORDER BY id"
    );

    if (
        targetQuestions.length > 0 &&
        JSON.stringify(targetQuestions) !== JSON.stringify(sourceQuestions)
    ) {
        throw new Error(
            "A tabela perguntas do staging contém dados diferentes; importação recusada."
        );
    }

    for (const table of TABLES) {
        if (table === "perguntas" && targetQuestions.length > 0) {
            continue;
        }
        if (await countRows(database, table) !== 0) {
            throw new Error(
                `A tabela ${table} do staging não está vazia; importação recusada.`
            );
        }
    }
}

async function importTables(database, source) {
    await database.runAsync(
        `LOCK TABLE ${TABLES.join(", ")} IN ACCESS EXCLUSIVE MODE`
    );
    await assertTargetReady(database, source);

    for (const table of TABLES) {
        const existingCount = await countRows(database, table);
        if (existingCount > 0) {
            continue;
        }

        const orderColumn = AUTO_ID_TABLES.has(table)
            ? "id"
            : table === "perfis_cadastro" || table === "versoes_autenticacao"
                ? "aluno_id"
                : "curriculo_id";
        const rows = await sqliteAll(
            source,
            `SELECT * FROM ${table} ORDER BY ${orderColumn}`
        );

        for (const row of rows) {
            const columns = Object.keys(row);
            if (columns.length === 0 || columns.some(
                column => !/^[a-z_][a-z0-9_]*$/i.test(column)
            )) {
                throw new Error(`A tabela ${table} tem uma coluna inesperada.`);
            }

            const quotedColumns = columns
                .map(column => `"${column}"`)
                .join(", ");
            const placeholders = columns.map(() => "?").join(", ");
            await database.runAsync(
                `INSERT INTO ${table} (${quotedColumns}) VALUES (${placeholders})`,
                columns.map(column => row[column])
            );
        }
    }

    for (const table of AUTO_ID_TABLES) {
        await database.getAsync(`
            SELECT setval(
                pg_get_serial_sequence('${table}', 'id'),
                GREATEST(COALESCE(MAX(id), 1), 1),
                COUNT(*) > 0
            )
            FROM ${table}
        `);
    }

    for (const table of TABLES) {
        const sourceCount = await sqliteGet(
            source,
            `SELECT COUNT(*) AS total FROM ${table}`
        );
        const targetCount = await countRows(database, table);
        if (Number(sourceCount.total) !== targetCount) {
            throw new Error(`A contagem de registros divergiu na tabela ${table}.`);
        }

        const orderColumn = AUTO_ID_TABLES.has(table)
            ? "id"
            : table === "perfis_cadastro" || table === "versoes_autenticacao"
                ? "aluno_id"
                : "curriculo_id";
        const sourceRows = await sqliteAll(
            source,
            `SELECT * FROM ${table} ORDER BY ${orderColumn}`
        );
        const targetRows = await database.allAsync(
            `SELECT * FROM ${table} ORDER BY ${orderColumn}`
        );
        if (
            JSON.stringify(normalizeRows(sourceRows)) !==
            JSON.stringify(normalizeRows(targetRows))
        ) {
            throw new Error(`Os dados divergiram na tabela ${table}.`);
        }
    }
}

async function runMigration(environment = process.env) {
    if (environment.NODE_ENV === "production" || environment.RENDER) {
        throw new Error("A importação de dados está bloqueada em produção.");
    }
    if (
        environment.MIGRATION_SOURCE_IS_SYNTHETIC !== "true" ||
        environment.MIGRATION_STAGING_CONFIRMATION !==
            "IMPORT_SYNTHETIC_DATA_TO_EMPTY_STAGING"
    ) {
        throw new Error(
            "Confirme explicitamente que a origem contém somente dados sintéticos e o destino é staging."
        );
    }
    if (!environment.STAGING_DATABASE_URL) {
        throw new Error("STAGING_DATABASE_URL não foi configurada.");
    }
    if (!environment.SQLITE_SOURCE_PATH || !environment.SQLITE_BACKUP_PATH) {
        throw new Error(
            "Informe SQLITE_SOURCE_PATH e SQLITE_BACKUP_PATH absolutos."
        );
    }

    const repositoryDatabase = path.resolve(__dirname, "database.db");
    if (
        path.resolve(environment.SQLITE_SOURCE_PATH).toLowerCase() ===
        repositoryDatabase.toLowerCase()
    ) {
        throw new Error(
            "A importação do banco SQLite original do repositório está bloqueada; use um banco sintético separado."
        );
    }

    const original = await openSqlite(
        environment.SQLITE_SOURCE_PATH,
        sqlite3.OPEN_READONLY
    );
    try {
        const names = await sourceTables(original);
        const missing = TABLES.filter(table => !names.has(table));
        if (missing.length > 0) {
            throw new Error(
                `O banco sintético não contém todas as tabelas esperadas: ${missing.join(", ")}.`
            );
        }
        const studentEmails = await sqliteAll(original, "SELECT email FROM alunos");
        if (studentEmails.some(
            student => !/@example\.test$/i.test(String(student.email || ""))
        )) {
            throw new Error(
                "A origem contém e-mails fora do domínio sintético example.test; importação recusada."
            );
        }
    } finally {
        await closeSqlite(original);
    }

    const backupPath = await createConsistentBackup(
        environment.SQLITE_SOURCE_PATH,
        environment.SQLITE_BACKUP_PATH
    );
    const source = await openSqlite(backupPath, sqlite3.OPEN_READONLY);
    let database;

    try {
        const names = await sourceTables(source);
        const missing = TABLES.filter(table => !names.has(table));
        if (missing.length > 0) {
            throw new Error(
                `O backup não contém todas as tabelas esperadas: ${missing.join(", ")}.`
            );
        }

        database = createDatabase({
            provider: "postgres",
            databaseUrl: environment.STAGING_DATABASE_URL,
            ssl: { rejectUnauthorized: true }
        });
        await database.waitForIdle();

        await database.transaction(async () => {
            await importTables(database, source);
        });

        console.log(
            "Migração sintética para staging concluída. O banco SQLite original foi mantido."
        );
        return backupPath;
    } finally {
        await closeSqlite(source);
        if (database) {
            await new Promise((resolve, reject) => {
                database.close(error => error ? reject(error) : resolve());
            });
        }
    }
}

if (require.main === module) {
    runMigration().catch(error => {
        console.error(
            "Migração para staging interrompida:",
            error.code || error.message
        );
        process.exitCode = 1;
    });
}

module.exports = {
    TABLES,
    createConsistentBackup,
    runMigration
};
