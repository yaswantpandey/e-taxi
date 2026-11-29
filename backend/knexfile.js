'use strict';
require('dotenv').config();

const connection = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  timezone: 'Z',
  dateStrings: false,
  supportBigNumbers: true,
  bigNumberStrings: false,
  multipleStatements: false, // defence-in-depth against stacked-query injection
  ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: true } : undefined,
};

module.exports = {
  client: 'mysql2',
  connection,
  pool: {
    min: 1,
    max: 10,
    // Some local servers (e.g. WAMP) default to MyISAM; the schema needs InnoDB (FKs, transactions).
    afterCreate: (conn, done) => conn.query("SET SESSION default_storage_engine = 'InnoDB'", (err) => done(err, conn)),
  },
  migrations: { directory: './src/db/migrations', tableName: 'knex_migrations' },
  seeds: { directory: './src/db/seeds' },
};
