import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.ts';
import {
  applyMigrations,
  openDatabase,
  readSettings,
  writeSettings,
  type DatabaseHandle,
} from '../src/db/index.ts';
import { SEEDED_SETTINGS } from './admin-config-fixture.ts';

describe('openDatabase on a file', () => {
  let dir = '';

  afterEach(() => {
    if (dir !== '') {
      rmSync(dir, { recursive: true, force: true });
      dir = '';
    }
  });

  it('creates a 0600 database file before application writes under a permissive umask', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'platform.db');
    const previous = process.umask(0o000);

    try {
      const db = openDatabase(dbPath);

      try {
        expect(statSync(dbPath).mode & 0o777).toBe(0o600);
        db.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
        expect(statSync(dbPath).mode & 0o777).toBe(0o600);
      } finally {
        db.close();
      }
    } finally {
      process.umask(previous);
    }
  });

  it('opens a file database in WAL mode with 0600 sidecars while open', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'platform.db');
    const db = openDatabase(dbPath);

    try {
      db.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
      // better-sqlite3 Statement.get() is untyped; PRAGMA journal_mode returns one named column.
      const pragma = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };

      expect(pragma.journal_mode).toBe('wal');
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
      expect(statSync(`${dbPath}-wal`).mode & 0o777).toBe(0o600);
      expect(statSync(`${dbPath}-shm`).mode & 0o777).toBe(0o600);
    } finally {
      db.close();
    }
  });

  it('reopens the same file and reads a previously written sentinel', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'platform.db');
    const first = openDatabase(dbPath);

    try {
      first.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
      first.prepare('INSERT INTO sentinel (value) VALUES (?)').run('keep-me');
    } finally {
      first.close();
    }

    const second = openDatabase(dbPath);

    try {
      // better-sqlite3 Statement.get() is untyped; the query returns one named column.
      const row = second.prepare('SELECT value FROM sentinel').get() as { value: string };

      expect(row.value).toBe('keep-me');
    } finally {
      second.close();
    }
  });

  it('creates missing parent directories then opens the database', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'nested', 'platform.db');
    const db = openDatabase(dbPath);

    try {
      expect(statSync(dbPath).isFile()).toBe(true);
    } finally {
      db.close();
    }
  });

  it('tightens a preexisting 0644 database file to 0600', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'platform.db');
    writeFileSync(dbPath, '');
    chmodSync(dbPath, 0o644);
    const db = openDatabase(dbPath);

    try {
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    } finally {
      db.close();
    }
  });

  it.each([
    { kind: 'direct directory', viaAlias: false },
    { kind: 'symlink to a directory', viaAlias: true },
  ])('rejects $kind without changing mode or child access', ({ viaAlias }) => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const destination = join(dir, 'not-a-db');
    mkdirSync(destination, { mode: 0o750 });
    chmodSync(destination, 0o750);
    const child = join(destination, 'sentinel.txt');
    writeFileSync(child, 'keep-me');
    const requested = viaAlias ? join(dir, 'alias.db') : destination;
    if (viaAlias) {
      symlinkSync(destination, requested);
    }

    try {
      expect(() => {
        openDatabase(requested);
      }).toThrow();
      expect(statSync(destination).isDirectory()).toBe(true);
      expect(statSync(destination).mode & 0o777).toBe(0o750);
      expect(readFileSync(child, 'utf8')).toBe('keep-me');
    } finally {
      chmodSync(destination, 0o750);
    }
  });

  it('rejects a relative filename whose spelling the driver would trim', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const previous = process.cwd();
    let leaked: ReturnType<typeof openDatabase> | undefined;

    try {
      process.chdir(dir);
      try {
        leaked = openDatabase(' platform.db');
      } catch {
        leaked = undefined;
      }
      leaked?.close();
      expect(leaked).toBeUndefined();
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      leaked?.close();
      process.chdir(previous);
    }
  });

  it('opens a filename whose internal basename contains whitespace', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const dbPath = join(dir, 'platform db.sqlite');
    const db = openDatabase(dbPath);

    try {
      expect(statSync(dbPath).isFile()).toBe(true);
      expect(statSync(dbPath).mode & 0o777).toBe(0o600);
    } finally {
      db.close();
    }
  });

  it('rejects a padded filename without mutating a preexisting trimmed database', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const trimmed = join(dir, 'platform.db');
    const first = openDatabase(trimmed);

    try {
      first.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
      first.prepare('INSERT INTO sentinel (value) VALUES (?)').run('keep-me');
    } finally {
      first.close();
    }

    chmodSync(trimmed, 0o644);
    const snapshot = readFileSync(trimmed);
    const requested = `${trimmed} `;
    let leaked: ReturnType<typeof openDatabase> | undefined;

    try {
      leaked = openDatabase(requested);
    } catch {
      leaked = undefined;
    }
    leaked?.close();

    expect(leaked).toBeUndefined();
    expect(() => {
      statSync(requested);
    }).toThrow(/ENOENT/);
    expect(statSync(trimmed).mode & 0o777).toBe(0o644);
    expect(readFileSync(trimmed)).toEqual(snapshot);
    const verify = openDatabase(trimmed);

    try {
      const row = verify.prepare('SELECT value FROM sentinel').get() as { value: string };
      expect(row.value).toBe('keep-me');
    } finally {
      verify.close();
    }
  });

  it('secures target WAL and SHM when opening through a symlink alias', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const target = join(dir, 'target.db');
    const alias = join(dir, 'alias.db');
    const first = openDatabase(target);

    try {
      first.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
      first.prepare('INSERT INTO sentinel (value) VALUES (?)').run('keep-me');
      chmodSync(target, 0o644);
      chmodSync(`${target}-wal`, 0o644);
      chmodSync(`${target}-shm`, 0o644);
      symlinkSync(target, alias);
      const second = openDatabase(alias);

      try {
        expect(statSync(target).mode & 0o777).toBe(0o600);
        expect(statSync(`${target}-wal`).mode & 0o777).toBe(0o600);
        expect(statSync(`${target}-shm`).mode & 0o777).toBe(0o600);
        const row = second.prepare('SELECT value FROM sentinel').get() as { value: string };
        expect(row.value).toBe('keep-me');
      } finally {
        second.close();
      }
    } finally {
      first.close();
    }
  });

  it('secures a trailing-space target opened through a canonical alias', () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-db-'));
    const seed = join(dir, 'seed.db');
    const paddedTarget = join(dir, 'target.db ');
    const alias = join(dir, 'alias.db');
    const first = openDatabase(seed);

    try {
      first.exec('CREATE TABLE sentinel (value TEXT NOT NULL)');
      first.prepare('INSERT INTO sentinel (value) VALUES (?)').run('keep-me');
      copyFileSync(seed, paddedTarget);
      copyFileSync(`${seed}-wal`, `${paddedTarget}-wal`);
      copyFileSync(`${seed}-shm`, `${paddedTarget}-shm`);
      chmodSync(paddedTarget, 0o644);
      chmodSync(`${paddedTarget}-wal`, 0o644);
      chmodSync(`${paddedTarget}-shm`, 0o644);
      symlinkSync(paddedTarget, alias);
      const second = openDatabase(alias);

      try {
        expect(statSync(paddedTarget).mode & 0o777).toBe(0o600);
        expect(statSync(`${paddedTarget}-wal`).mode & 0o777).toBe(0o600);
        expect(statSync(`${paddedTarget}-shm`).mode & 0o777).toBe(0o600);
        expect(() => {
          statSync(join(dir, 'target.db'));
        }).toThrow(/ENOENT/);
        const row = second.prepare('SELECT value FROM sentinel').get() as { value: string };
        expect(row.value).toBe('keep-me');
      } finally {
        second.close();
      }
    } finally {
      first.close();
    }
  });
});

describe('platform startup on a real database file', () => {
  let dir = '';
  let live: DatabaseHandle | undefined;

  afterEach(() => {
    if (live?.open === true) {
      live.close();
    }
    live = undefined;
    if (dir !== '') {
      rmSync(dir, { recursive: true, force: true });
      dir = '';
    }
  });

  it('closes the acquired handle on app shutdown and keeps settings after reopen', async () => {
    dir = mkdtempSync(join(tmpdir(), 'dsh-team-startup-'));
    const dbPath = join(dir, 'platform.db');
    const db = openDatabase(dbPath);
    live = db;
    applyMigrations(db);
    writeSettings(db, { idleMinutes: 15 });
    expect(db.open).toBe(true);

    const app = await buildApp(
      {
        host: '127.0.0.1',
        port: 0,
        logLevel: 'silent',
        dataDir: dir,
        managedConfigDir: `${dir}/managed-config`,
        dockerSocketPath: '/var/run/docker.sock',
        userImage: 'dsh-team-user:local',
        seccompProfilePath: '/unused/seccomp.json',
        subnetPool: '172.30.0.0/16',
        upstreamMode: 'published-loopback',
        platformContainerName: 'dsh-team-platform',
        publicUrl: 'http://127.0.0.1',
        authority: '127.0.0.1',
        cookieSecure: false,
        trustedProxies: [],
        documentServer: null,
      },
      db,
    );
    await app.close();

    expect(db.open).toBe(false);

    const reopened = openDatabase(dbPath);
    try {
      applyMigrations(reopened);
      expect(readSettings(reopened).idleMinutes).toBe(15);
      expect(
        reopened.prepare('SELECT version FROM schema_migrations ORDER BY version').all(),
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })));
    } finally {
      reopened.close();
    }
  });
});

it('forward migration preserves historical instance data and leaves unknown immutable image identity null', () => {
  const root = mkdtempSync(join(tmpdir(), 'dsh-image-migration-'));
  const original = join(root, 'initial');
  mkdirSync(original);
  copyFileSync(
    new URL('../src/db/migrations/1-initial.sql', import.meta.url),
    join(original, '1-initial.sql'),
  );
  let database = openDatabase(join(root, 'platform.db'));
  try {
    applyMigrations(database, original);
    database
      .prepare(
        "INSERT INTO users VALUES ('abcdefghijkl', 'historical@example.test', 'unused', 'employee', 'active', 1)",
      )
      .run();
    database
      .prepare(
        `INSERT INTO instances (user_id, status, container_id, image_tag, dsh_cookie, upstream_host, upstream_port, last_started_at)
      VALUES ('abcdefghijkl', 'starting', ?, 'historical:mutable', 'historical-credential', '127.0.0.1', 12345, 7)`,
      )
      .run('b'.repeat(64));
    database
      .prepare(
        "INSERT INTO platform_sessions VALUES ('historical-token-hash', 'abcdefghijkl', 2, 3)",
      )
      .run();
    database.prepare("INSERT INTO settings VALUES ('historical-setting', 'preserved')").run();
    database
      .prepare(
        "INSERT INTO audit_events(created_at,event_type,details,target) VALUES (4,'instance.created','{}','abcdefghijkl')",
      )
      .run();
    const historical = {
      users: database.prepare('SELECT * FROM users').all(),
      sessions: database.prepare('SELECT * FROM platform_sessions').all(),
      settings: database
        .prepare<[], { key: string; value: string }>('SELECT * FROM settings ORDER BY key')
        .all(),
      audits: database.prepare('SELECT * FROM audit_events').all(),
    };

    applyMigrations(database);
    applyMigrations(database);
    database
      .prepare(
        `INSERT INTO creation_attempts
      (user_id,attempt_id,account_created_at,image_id,image_tag,network_id,network_subnet,
       overlay_path,upstream_mode,prior_instance_hash,created_at)
      VALUES ('abcdefghijkl','pending-attempt',1,?,'captured:image',?,'172.30.0.0/28',
              '/managed/captured.yml','network',?,5)`,
      )
      .run(`sha256:${'a'.repeat(64)}`, 'b'.repeat(64), 'c'.repeat(64));
    database.close();
    database = openDatabase(join(root, 'platform.db'));
    applyMigrations(database);

    expect({
      users: database.prepare('SELECT * FROM users').all(),
      sessions: database.prepare('SELECT * FROM platform_sessions').all(),
      settings: database.prepare('SELECT * FROM settings ORDER BY key').all(),
      audits: database.prepare('SELECT * FROM audit_events').all(),
    }).toEqual({
      ...historical,
      // ORDER BY key is a byte comparison; seeded keys sort on both sides of the historical row.
      settings: [...historical.settings, ...SEEDED_SETTINGS].sort((left, right) =>
        left.key < right.key ? -1 : Number(left.key > right.key),
      ),
    });
    expect(database.prepare('SELECT attempt_id,container_id FROM creation_attempts').get()).toEqual(
      {
        attempt_id: 'pending-attempt',
        container_id: null,
      },
    );

    expect(database.prepare('SELECT * FROM instances').get()).toMatchObject({
      user_id: 'abcdefghijkl',
      status: 'starting',
      container_id: 'b'.repeat(64),
      image_tag: 'historical:mutable',
      image_id: null,
      dsh_cookie: 'historical-credential',
      upstream_host: '127.0.0.1',
      upstream_port: 12345,
      last_started_at: 7,
      instance_token_hash: null,
      document_server_mode: null,
      document_server_container_id: null,
      document_server_reason: null,
    });
    expect(
      database.prepare('SELECT version FROM schema_migrations ORDER BY version').all(),
    ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })));
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['a fresh database', 'a version-8 database'] as const)(
  'migration 9 gives %s an empty agent_settings table and a ledger through 10',
  (start) => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-agent-settings-migration-'));
    const shipped = new URL('../src/db/migrations/', import.meta.url);
    const earlier = join(root, 'through-8');
    mkdirSync(earlier);
    for (const name of readdirSync(shipped).filter((file) => /^[1-8]-.+\.sql$/.test(file)))
      copyFileSync(new URL(name, shipped), join(earlier, name));
    const tables = (database: DatabaseHandle) =>
      database
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_settings'",
        )
        .all();
    let database = openDatabase(join(root, 'platform.db'));
    try {
      if (start === 'a version-8 database') {
        applyMigrations(database, earlier);
        expect(tables(database)).toEqual([]);
        database.close();
        database = openDatabase(join(root, 'platform.db'));
      }

      applyMigrations(database);

      expect(tables(database)).toEqual([{ name: 'agent_settings' }]);
      expect(database.prepare('SELECT * FROM agent_settings').all()).toEqual([]);
      expect(
        database.prepare('SELECT version FROM schema_migrations ORDER BY version').all(),
      ).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })));
    } finally {
      database.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each(['a fresh database', 'a version-9 database'] as const)(
  'migration 10 gives %s an empty profile_packages table, keeps its rows and closes',
  (start) => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-profile-packages-migration-'));
    const shipped = new URL('../src/db/migrations/', import.meta.url);
    const earlier = join(root, 'through-9');
    mkdirSync(earlier);
    for (const name of readdirSync(shipped).filter((file) => /^[1-9]-.+\.sql$/.test(file)))
      copyFileSync(new URL(name, shipped), join(earlier, name));
    const tables = (database: DatabaseHandle) =>
      database
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'profile_packages'",
        )
        .all();
    const ledger = (database: DatabaseHandle) =>
      database.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    const rows = (database: DatabaseHandle) => ({
      users: database.prepare('SELECT * FROM users ORDER BY id').all(),
      agents: database.prepare('SELECT * FROM agent_settings ORDER BY agent_id').all(),
    });
    const user = {
      id: 'abcdefghijkl',
      email: 'historical@example.test',
      password_hash: 'unused',
      role: 'employee',
      status: 'active',
      created_at: 1,
    };
    const historical =
      start === 'a version-9 database'
        ? { users: [user], agents: [{ agent_id: 'office-writer', enabled: 0 }] }
        : { users: [], agents: [] };
    let database = openDatabase(join(root, 'platform.db'));
    try {
      if (start === 'a version-9 database') {
        applyMigrations(database, earlier);
        database
          .prepare(
            'INSERT INTO users VALUES (@id, @email, @password_hash, @role, @status, @created_at)',
          )
          .run(user);
        database.prepare("INSERT INTO agent_settings VALUES ('office-writer', 0)").run();
        expect(tables(database)).toEqual([]);
        expect(ledger(database)).toEqual(
          [1, 2, 3, 4, 5, 6, 7, 8, 9].map((version) => ({ version })),
        );
        database.close();
        database = openDatabase(join(root, 'platform.db'));
      }

      applyMigrations(database);

      expect(tables(database)).toEqual([{ name: 'profile_packages' }]);
      expect(database.prepare('SELECT * FROM profile_packages').all()).toEqual([]);
      expect(rows(database)).toEqual(historical);
      expect(ledger(database)).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((version) => ({ version })),
      );
      database.close();
      expect(database.open).toBe(false);
    } finally {
      if (database.open) database.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
