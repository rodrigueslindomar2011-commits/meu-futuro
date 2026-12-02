const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const sqlite3 = require("sqlite3").verbose();
const test = require("node:test");
const {
    createConsistentBackup,
    runMigration
} = require("../backend/migrate-sqlite-to-postgres");

function openDatabase(
    filePath,
    mode = sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE
) {
    return new Promise((resolve, reject) => {
        const database = new sqlite3.Database(filePath, mode, error =>
            error ? reject(error) : resolve(database)
        );
    });
}

function run(database, sql, params = []) {
    return new Promise((resolve, reject) => {
        database.run(sql, params, error => error ? reject(error) : resolve());
    });
}

function get(database, sql) {
    return new Promise((resolve, reject) => {
        database.get(sql, (error, row) => error ? reject(error) : resolve(row));
    });
}

function close(database) {
    return new Promise((resolve, reject) => {
        database.close(error => error ? reject(error) : resolve());
    });
}

test("cria e valida backup SQLite consistente sem alterar a origem", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-db-backup-")
    );
    const sourcePath = path.join(directory, "synthetic.sqlite");
    const backupPath = path.join(directory, "synthetic.sqlite.backup");
    const source = await openDatabase(sourcePath);

    try {
        await run(source, "CREATE TABLE synthetic_records (id INTEGER PRIMARY KEY, value TEXT)");
        await run(source, "INSERT INTO synthetic_records VALUES (?, ?)", [1, "synthetic"]);
    } finally {
        await close(source);
    }

    try {
        assert.equal(
            await createConsistentBackup(sourcePath, backupPath),
            backupPath
        );
        const backup = await openDatabase(backupPath, sqlite3.OPEN_READONLY);
        try {
            const row = await get(
                backup,
                "SELECT id, value FROM synthetic_records WHERE id = 1"
            );
            assert.deepEqual(row, { id: 1, value: "synthetic" });
        } finally {
            await close(backup);
        }
        assert.ok(fs.existsSync(sourcePath));
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test("não inicia importação sem confirmações de staging sintético", async () => {
    await assert.rejects(
        runMigration({}),
        /Confirme explicitamente/
    );
});

test("recusa o banco SQLite original antes de criar qualquer backup", async () => {
    const directory = fs.mkdtempSync(
        path.join(os.tmpdir(), "meu-futuro-db-migration-guard-")
    );
    const backupPath = path.join(directory, "must-not-exist.sqlite.backup");

    try {
        await assert.rejects(
            runMigration({
                MIGRATION_SOURCE_IS_SYNTHETIC: "true",
                MIGRATION_STAGING_CONFIRMATION:
                    "IMPORT_SYNTHETIC_DATA_TO_EMPTY_STAGING",
                STAGING_DATABASE_URL: "postgres://unused.invalid/test",
                SQLITE_SOURCE_PATH: path.join(
                    __dirname,
                    "..",
                    "backend",
                    "database.db"
                ),
                SQLITE_BACKUP_PATH: backupPath
            }),
            /banco SQLite original/
        );
        assert.equal(fs.existsSync(backupPath), false);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
