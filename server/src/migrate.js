import { connect, migrate } from './db.js';

const sql = connect(process.env.DATABASE_URL);
await migrate(sql);
await sql.end();
console.log('migrations applied');
