import assert from 'node:assert/strict';
import { test } from 'node:test';

import { StoreError } from '@sacty/contracts/store';

import { parseAddress, type Address, type ServerDriver } from '../src/server/address.js';

const socket = '/cloudsql/example-project:asia-northeast1:journal';
const base = { user: 'app', password: 'p w', database: 'journal', tls: undefined };
const encrypted = { ...base, tls: { verify: 'none' as const } };
const remote = { ...base, host: 'db.example.com' };

const accepted: [ServerDriver, string, Address][] = [
  ['postgres', 'postgres://app:p%20w@127.0.0.1:6432/journal', { ...base, host: '127.0.0.1', port: 6432 }],
  ['postgres', 'postgresql://app:p%20w@[::1]/journal', { ...base, host: '::1', port: 5432 }],
  ['postgres', `postgres://app:p%20w@/journal?host=${socket}`, { ...base, host: socket, port: 5432 }],
  [
    'postgres',
    `postgres://app:p%20w@${encodeURIComponent(socket)}/journal`,
    { ...base, host: socket, port: 5432 },
  ],
  [
    'postgres',
    `host=${socket} dbname=journal user=app password='p w' sslmode=disable`,
    { ...base, host: socket, port: 5432 },
  ],
  [
    'postgres',
    String.raw`host = localhost port=5433 dbname=journal user=app password='it\'s \\' `,
    { ...base, host: 'localhost', port: 5433, password: "it's \\" },
  ],
  // MySQL is encrypted on this host as well, so that a login does not depend on a cached password.
  ['mysql', 'mysql://app:p%20w@localhost/journal', { ...encrypted, host: 'localhost', port: 3306 }],
  [
    'mysql',
    'app:a@tcp(b:c/@tcp(127.0.0.1:3307)/journal',
    { ...encrypted, host: '127.0.0.1', port: 3307, password: 'a@tcp(b:c/' },
  ],
  ['mysql', 'app@tcp([::1]:3307)/journal', { ...encrypted, host: '::1', port: 3307, password: '' }],
  ['mysql', 'mysql://app:p%20w@127.0.0.1/journal?tls=false', { ...base, host: '127.0.0.1', port: 3306 }],
  [
    'mysql',
    'mysql://app:p%20w@127.0.0.1/journal?tls=true',
    { ...base, host: '127.0.0.1', port: 3306, tls: { verify: 'full' } },
  ],
  ['mysql', `app:p w@unix(${socket})/journal?charset=utf8mb4`, { ...base, host: socket, port: 3306 }],
  // A remote server is verified unless the user has decided otherwise.
  [
    'postgres',
    'postgres://app:p%20w@db.example.com/journal',
    { ...remote, port: 5432, tls: { verify: 'full', root: undefined } },
  ],
  ['mysql', 'app:p w@tcp(db.example.com)/journal', { ...remote, port: 3306, tls: { verify: 'full' } }],
  [
    'mysql',
    'app:p w@tcp(localhost.example.com)/journal',
    { ...base, host: 'localhost.example.com', port: 3306, tls: { verify: 'full' } },
  ],
  ['postgres', 'postgres://app:p%20w@db.example.com/journal?sslmode=disable', { ...remote, port: 5432 }],
  [
    'postgres',
    'postgres://app:p%20w@db.example.com/journal?sslmode=require',
    { ...remote, port: 5432, tls: { verify: 'none' } },
  ],
  [
    'postgres',
    'postgres://app:p%20w@db.example.com/journal?sslmode=verify-ca&sslrootcert=/etc/ca.pem',
    { ...remote, port: 5432, tls: { verify: 'ca', root: '/etc/ca.pem' } },
  ],
  [
    'mysql',
    'mysql://app:p%20w@db.example.com/journal?tls=skip-verify',
    { ...remote, port: 3306, tls: { verify: 'none' } },
  ],
];

test('reads the supported notations', () => {
  for (const [driver, dsn, address] of accepted) assert.deepEqual(parseAddress(driver, dsn), address, dsn);
});

const rejected: [ServerDriver, string][] = [
  ['postgres', ''],
  ['postgres', 'postgres://127.0.0.1/journal'],
  ['postgres', 'postgres://SENSITIVE@/journal'],
  ['postgres', 'postgres://SENSITIVE@127.0.0.1'],
  ['postgres', 'postgres://app:SENSITIVE%gh@127.0.0.1/journal'],
  ['postgres', 'postgres://app:SENSITIVE@127.0.0.1:70000/journal'],
  ['postgres', 'postgres://app:SENSITIVE@one,two/journal'],
  ['postgres', 'postgres://app:SENSITIVE@one/journal?host=two'],
  ['postgres', 'postgres://app:SENSITIVE@one/journal?sslmode=prefer'],
  ['postgres', 'postgres://app:SENSITIVE@one/journal?channel_binding=require'],
  ['postgres', 'mysql://app:SENSITIVE@one/journal'],
  ['postgres', 'dbname=journal user=SENSITIVE'],
  ['postgres', "host=one dbname=journal user=app password='SENSITIVE"],
  ['mysql', 'postgres://app:SENSITIVE@one/journal'],
  ['mysql', 'app:SENSITIVE@/journal'],
  ['mysql', 'app:SENSITIVE@tcp(one)/'],
  ['mysql', 'app:SENSITIVE@unix(relative)/journal'],
  ['mysql', 'app:SENSITIVE@tcp(one)/journal?tls=preferred'],
  ['mysql', 'app:SENSITIVE@tcp(one)/journal?charset=latin1'],
  ['mysql', 'app:SENSITIVE@tcp(one)/journal?multiStatements=true'],
  ['mysql', 'app:SENSITIVE@tcp(one)/journal?allowAllFiles=true'],
];

test('neither completes nor repeats a connection string that is unclear', () => {
  for (const [driver, dsn] of rejected) {
    assert.throws(
      () => parseAddress(driver, dsn),
      (error) => {
        assert(error instanceof StoreError, dsn);
        assert.equal(error.code, 'address');
        assert.equal(error.cause, undefined);
        assert.doesNotMatch(String(error.stack), /SENSITIVE/);
        return true;
      },
      dsn,
    );
  }
});
