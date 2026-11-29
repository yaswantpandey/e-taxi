'use strict';
const knex = require('knex');
const knexConfig = require('../../knexfile');

// Single shared pool. All queries go through Knex bindings (parameterized) — never string-concat user input.
const db = knex(knexConfig);

module.exports = db;
