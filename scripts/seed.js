// GROUP GUARDIAN — seed script (DEMO data only)
const path = require('path');
const db = require('../src/db');
const { seedDemo } = require('../src/seedData');

const dbPath = process.argv[2] || undefined;
db.openDatabase(dbPath);
const result = seedDemo();
console.log('Seed result:', JSON.stringify(result));
console.log('DB:', db.getDbPath(), '| SQLite engine:', db.getEngineName());
db.closeDatabase();
